/**
 * The normalized scene model.
 *
 * Figma's node tree is a nested, transform-relative structure. Morphing needs
 * the opposite: a flat list of elements in absolute coordinates, each one
 * independently animatable. Everything here is derived from real Figma layer
 * data (paints, geometry, effects, type) — nothing is rasterized upstream.
 */

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** Straight (non-premultiplied) sRGB, channels 0..1. */
export interface RGBA {
  r: number
  g: number
  b: number
  a: number
}

export interface GradientStop {
  /** 0..1 along the gradient axis. */
  position: number
  color: RGBA
}

export type Paint =
  | { kind: 'solid'; color: RGBA; opacity: number; blendMode: string }
  | {
      kind: 'linear'
      stops: GradientStop[]
      /** Gradient axis in the element's own unit space (0..1 on each axis). */
      from: { x: number; y: number }
      to: { x: number; y: number }
      opacity: number
      blendMode: string
    }
  | {
      kind: 'radial' | 'angular' | 'diamond'
      stops: GradientStop[]
      /**
       * Figma's three gradient handles in unit space: [centre, end of the
       * first radius, end of the second radius]. Kept as raw handles rather
       * than collapsed to a radius+angle, because unit space is non-uniform —
       * converting to a scalar radius before knowing the pixel box silently
       * distorts every gradient on a non-square element.
       */
      handles: [
        { x: number; y: number },
        { x: number; y: number },
        { x: number; y: number },
      ]
      opacity: number
      blendMode: string
    }
  | {
      kind: 'image'
      /** Resolved absolute URL for the image fill. */
      url: string
      scaleMode: 'FILL' | 'FIT' | 'TILE' | 'STRETCH'
      /** Tile scale for TILE mode. */
      scalingFactor: number
      rotation: number
      opacity: number
      blendMode: string
    }

export type Effect =
  | {
      kind: 'drop-shadow' | 'inner-shadow'
      color: RGBA
      offset: { x: number; y: number }
      radius: number
      spread: number
    }
  | { kind: 'layer-blur' | 'background-blur'; radius: number }

/**
 * A run of characters sharing one style. Figma stores mixed formatting as a
 * per-character override table; collapsing it into runs preserves things like
 * a bold word inside a sentence, which a uniform-style model would flatten.
 */
export interface TextSegment {
  text: string
  fontFamily?: string
  fontWeight?: number
  italic?: boolean
  fontSize?: number
  letterSpacing?: number
  decoration?: 'NONE' | 'UNDERLINE' | 'STRIKETHROUGH'
  fills?: Paint[]
}

export interface TextSpec {
  characters: string
  /** Present only when the node has mixed formatting. */
  segments?: TextSegment[]
  fontFamily: string
  /** Figma's style name, e.g. "Semi Bold Italic". Kept for font matching. */
  fontStyle: string
  fontWeight: number
  italic: boolean
  fontSize: number
  /** Resolved to px. */
  letterSpacing: number
  /** Resolved to px. Null means "auto" (use the font's natural leading). */
  lineHeight: number | null
  textAlign: 'LEFT' | 'CENTER' | 'RIGHT' | 'JUSTIFIED'
  verticalAlign: 'TOP' | 'CENTER' | 'BOTTOM'
  textCase: 'ORIGINAL' | 'UPPER' | 'LOWER' | 'TITLE'
  decoration: 'NONE' | 'UNDERLINE' | 'STRIKETHROUGH'
  /** True when Figma auto-sizes the box to the text rather than wrapping. */
  autoWidth: boolean
}

export interface VectorPath {
  d: string
  windingRule: 'NONZERO' | 'EVENODD'
}

export interface VectorSpec {
  /** Paths in node-local coordinates, origin at the element's top-left. */
  fillPaths: VectorPath[]
  strokePaths: VectorPath[]
}

export type ElementKind = 'box' | 'text' | 'vector'

export interface Element {
  id: string
  name: string
  kind: ElementKind
  /** Original Figma node type, e.g. FRAME / RECTANGLE / VECTOR / TEXT. */
  figmaType: string
  /** Ancestor layer names, root-first. Used as a matching signal. */
  path: string[]
  /** Paint order. Higher paints on top. */
  z: number

  /** Absolute, unrotated box relative to the scene origin. */
  rect: Rect
  /** Radians, about the box centre. */
  rotation: number
  opacity: number
  blendMode: string

  /** Per-corner: top-left, top-right, bottom-right, bottom-left. */
  radius: [number, number, number, number]
  /** Ellipses need a different geometry path than rounded rects. */
  isEllipse: boolean

  fills: Paint[]
  strokes: Paint[]
  strokeWeight: number
  strokeAlign: 'INSIDE' | 'OUTSIDE' | 'CENTER'
  dashPattern: number[]
  effects: Effect[]

  /**
   * Intersection of every clipping ancestor's box, in absolute coords.
   * Null when the element is unclipped.
   */
  clip: Rect | null

  text?: TextSpec
  vector?: VectorSpec

  /**
   * Figma's own render of this node.
   *
   * Vectors get SVG, so they stay resolution-independent through every scale
   * the morph puts them through. Icon-font text gets PNG, because there is no
   * vector form to ask for.
   *
   * Deliberately per-node rather than per-frame. The element keeps its real
   * box, so it still morphs, travels and fades like everything else; only its
   * *contents* come from Figma. A whole-frame screenshot would kill the morph.
   */
  imageFallback?: string
  /**
   * Inline SVG markup from Figma, for vectors.
   *
   * Inlined rather than referenced by URL because an <img> rasterizes at its
   * intrinsic size and is then bitmap-scaled by the stage transform — which is
   * what left icon edges hard. Inline markup re-rasterizes at final device
   * resolution, so the edges hold at any scale.
   */
  vectorSvg?: string
  /** Why Figma is drawing this node instead of us. Surfaced, not hidden. */
  fallbackReason?: 'icon-font' | 'no-geometry' | 'vector'
}

export interface FontRef {
  family: string
  weight: number
  italic: boolean
}

export interface Scene {
  /** Stable id: `${fileKey}:${nodeId}`. */
  id: string
  name: string
  width: number
  height: number
  /** Root frame paints, drawn behind every element. */
  background: Paint[]
  /** Root frame corner radii, so the whole artboard can morph its rounding. */
  radius: [number, number, number, number]
  elements: Element[]
  fonts: FontRef[]
  /** Non-fatal issues worth surfacing in the UI rather than hiding. */
  warnings: string[]
}
