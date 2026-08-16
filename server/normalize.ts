/**
 * Figma node tree -> flat, absolutely-positioned Scene.
 *
 * Three things make this non-trivial and worth doing properly:
 *
 *  1. Rotation. `absoluteBoundingBox` is the axis-aligned bounds of an already
 *     rotated shape, so using it would silently square up every rotated layer.
 *     We compose `relativeTransform` down the tree instead and recover the true
 *     box plus its angle.
 *  2. Flattening. Groups and frames carry opacity and clipping that children
 *     inherit visually. Once flattened, that inheritance has to be baked in.
 *  3. Gradients. Figma's gradient handles are the SVG gradient model in unit
 *     space, so they survive the trip exactly if we keep them in unit space.
 */

import type {
  Effect,
  Element,
  FontRef,
  Paint,
  RGBA,
  Rect,
  Scene,
  TextSegment,
  TextSpec,
  VectorPath,
} from '../src/engine/types'

/** 2x3 affine, laid out as [[a, c, tx], [b, d, ty]]. */
type Matrix = [[number, number, number], [number, number, number]]

const IDENTITY: Matrix = [
  [1, 0, 0],
  [0, 1, 0],
]

function multiply(A: Matrix, B: Matrix): Matrix {
  return [
    [
      A[0][0] * B[0][0] + A[0][1] * B[1][0],
      A[0][0] * B[0][1] + A[0][1] * B[1][1],
      A[0][0] * B[0][2] + A[0][1] * B[1][2] + A[0][2],
    ],
    [
      A[1][0] * B[0][0] + A[1][1] * B[1][0],
      A[1][0] * B[0][1] + A[1][1] * B[1][1],
      A[1][0] * B[0][2] + A[1][1] * B[1][2] + A[1][2],
    ],
  ]
}

function toMatrix(t: number[][] | undefined): Matrix {
  if (!t || t.length < 2) return IDENTITY
  return [
    [t[0][0] ?? 1, t[0][1] ?? 0, t[0][2] ?? 0],
    [t[1][0] ?? 0, t[1][1] ?? 1, t[1][2] ?? 0],
  ]
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

function toRGBA(c: any, extraOpacity = 1): RGBA {
  if (!c) return { r: 0, g: 0, b: 0, a: 0 }
  return {
    r: clamp01(c.r ?? 0),
    g: clamp01(c.g ?? 0),
    b: clamp01(c.b ?? 0),
    a: clamp01((c.a ?? 1) * extraOpacity),
  }
}

function convertPaint(p: any, images: Record<string, string>): Paint | null {
  if (!p || p.visible === false) return null
  const opacity = p.opacity ?? 1
  const blendMode = p.blendMode ?? 'NORMAL'

  if (p.type === 'SOLID') {
    return { kind: 'solid', color: toRGBA(p.color), opacity, blendMode }
  }

  const stops = (p.gradientStops ?? []).map((s: any) => ({
    position: clamp01(s.position ?? 0),
    color: toRGBA(s.color),
  }))

  const handles: { x: number; y: number }[] = p.gradientHandlePositions ?? []
  const p0 = handles[0] ?? { x: 0.5, y: 0 }
  const p1 = handles[1] ?? { x: 0.5, y: 1 }
  const p2 = handles[2] ?? { x: 0, y: 0.5 }

  if (p.type === 'GRADIENT_LINEAR') {
    return { kind: 'linear', stops, from: p0, to: p1, opacity, blendMode }
  }

  if (
    p.type === 'GRADIENT_RADIAL' ||
    p.type === 'GRADIENT_ANGULAR' ||
    p.type === 'GRADIENT_DIAMOND'
  ) {
    return {
      kind:
        p.type === 'GRADIENT_RADIAL'
          ? 'radial'
          : p.type === 'GRADIENT_ANGULAR'
            ? 'angular'
            : 'diamond',
      stops,
      handles: [
        { x: p0.x, y: p0.y },
        { x: p1.x, y: p1.y },
        { x: p2.x, y: p2.y },
      ],
      opacity,
      blendMode,
    }
  }

  if (p.type === 'IMAGE') {
    const url = p.imageRef ? images[p.imageRef] : undefined
    if (!url) return null
    return {
      kind: 'image',
      url,
      scaleMode: p.scaleMode ?? 'FILL',
      scalingFactor: p.scalingFactor ?? 1,
      rotation: ((p.rotation ?? 0) * Math.PI) / 180,
      opacity,
      blendMode,
    }
  }

  return null
}

function convertEffects(list: any[] | undefined): Effect[] {
  if (!list) return []
  const out: Effect[] = []
  for (const e of list) {
    if (e.visible === false) continue
    if (e.type === 'DROP_SHADOW' || e.type === 'INNER_SHADOW') {
      out.push({
        kind: e.type === 'DROP_SHADOW' ? 'drop-shadow' : 'inner-shadow',
        color: toRGBA(e.color),
        offset: { x: e.offset?.x ?? 0, y: e.offset?.y ?? 0 },
        radius: e.radius ?? 0,
        spread: e.spread ?? 0,
      })
    } else if (e.type === 'LAYER_BLUR' || e.type === 'BACKGROUND_BLUR') {
      out.push({
        kind: e.type === 'LAYER_BLUR' ? 'layer-blur' : 'background-blur',
        radius: e.radius ?? 0,
      })
    }
  }
  return out
}

function convertPaths(list: any[] | undefined): VectorPath[] {
  if (!list) return []
  return list
    .filter((g) => typeof g?.path === 'string' && g.path.length > 0)
    .map((g) => ({
      d: g.path as string,
      windingRule: g.windingRule === 'EVENODD' ? 'EVENODD' : 'NONZERO',
    }))
}

function cornerRadii(node: any): [number, number, number, number] {
  if (Array.isArray(node.rectangleCornerRadii) && node.rectangleCornerRadii.length === 4) {
    const [tl, tr, br, bl] = node.rectangleCornerRadii
    return [tl ?? 0, tr ?? 0, br ?? 0, bl ?? 0]
  }
  const r = node.cornerRadius ?? 0
  return [r, r, r, r]
}

function resolveLineHeight(style: any): number | null {
  if (!style) return null
  if (style.lineHeightUnit === 'INTRINSIC_%') return null
  if (typeof style.lineHeightPx === 'number') return style.lineHeightPx
  if (typeof style.lineHeightPercentFontSize === 'number' && style.fontSize) {
    return (style.lineHeightPercentFontSize / 100) * style.fontSize
  }
  return null
}

function weightFromStyle(style: any): number {
  if (typeof style?.fontWeight === 'number') return style.fontWeight
  const name = String(style?.fontPostScriptName ?? style?.fontStyle ?? '').toLowerCase()
  if (/thin|hairline/.test(name)) return 100
  if (/extralight|ultralight/.test(name)) return 200
  if (/light/.test(name)) return 300
  if (/medium/.test(name)) return 500
  if (/semibold|demibold/.test(name)) return 600
  if (/extrabold|ultrabold/.test(name)) return 800
  if (/black|heavy/.test(name)) return 900
  if (/bold/.test(name)) return 700
  return 400
}

/** Collapse Figma's per-character override table into styled runs. */
function buildSegments(node: any, images: Record<string, string>): TextSegment[] | undefined {
  const chars: string = node.characters ?? ''
  const overrides: number[] = node.characterStyleOverrides ?? []
  const table: Record<string, any> = node.styleOverrideTable ?? {}

  if (!chars || overrides.length === 0 || Object.keys(table).length === 0) return undefined

  const segments: TextSegment[] = []
  let runStart = 0
  // Missing entries mean "use the node style", which we model as id 0.
  const idAt = (i: number) => overrides[i] ?? 0

  for (let i = 1; i <= chars.length; i++) {
    if (i === chars.length || idAt(i) !== idAt(runStart)) {
      const id = idAt(runStart)
      const override = id ? table[String(id)] : undefined
      const seg: TextSegment = { text: chars.slice(runStart, i) }

      if (override) {
        if (override.fontFamily) seg.fontFamily = override.fontFamily
        if (override.fontSize) seg.fontSize = override.fontSize
        if (override.letterSpacing !== undefined) seg.letterSpacing = override.letterSpacing
        if (override.italic !== undefined) seg.italic = !!override.italic
        if (override.fontWeight || override.fontPostScriptName) {
          seg.fontWeight = weightFromStyle(override)
        }
        if (override.textDecoration) seg.decoration = override.textDecoration
        if (Array.isArray(override.fills)) {
          const fills = override.fills
            .map((f: any) => convertPaint(f, images))
            .filter(Boolean) as Paint[]
          if (fills.length) seg.fills = fills
        }
      }

      segments.push(seg)
      runStart = i
    }
  }

  // A single unstyled run carries no information the node style doesn't.
  if (segments.length <= 1 && !segments[0]?.fontWeight && !segments[0]?.fills) return undefined
  return segments
}

function buildText(node: any, images: Record<string, string>): TextSpec {
  const style = node.style ?? {}
  return {
    characters: node.characters ?? '',
    segments: buildSegments(node, images),
    fontFamily: style.fontFamily ?? 'Inter',
    fontStyle: style.fontPostScriptName ?? '',
    fontWeight: weightFromStyle(style),
    italic: !!style.italic,
    fontSize: style.fontSize ?? 16,
    letterSpacing: style.letterSpacing ?? 0,
    lineHeight: resolveLineHeight(style),
    textAlign: style.textAlignHorizontal ?? 'LEFT',
    verticalAlign: style.textAlignVertical ?? 'TOP',
    textCase: style.textCase ?? 'ORIGINAL',
    decoration: style.textDecoration ?? 'NONE',
    autoWidth: node.textAutoResize === 'WIDTH_AND_HEIGHT',
  }
}

function intersectRect(a: Rect | null, b: Rect): Rect {
  if (!a) return b
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.w, b.x + b.w)
  const bottom = Math.min(a.y + a.h, b.y + b.h)
  return { x, y, w: Math.max(0, right - x), h: Math.max(0, bottom - y) }
}

/**
 * Text that is really an icon.
 *
 * Two signals, because either alone is unreliable. Icon fonts overwhelmingly
 * map their glyphs into the Private Use Area, where no fallback face has
 * anything to draw — that is exactly what renders as tofu. And a handful of
 * families are icon sets by name even when they use real codepoints.
 */
const PRIVATE_USE = /[\uE000-\uF8FF\u{F0000}-\u{FFFFD}]/u
const ICON_FAMILIES =
  /material\s*(symbols|icons)|font\s*awesome|phosphor|feather|remix\s*icon|ionicons|lucide|sf\s*symbols|iconoir|tabler|bootstrap\s*icons|heroicons/i

function needsImageFallback(element: Element): 'icon-font' | 'no-geometry' | null {
  if (element.kind === 'text' && element.text) {
    const { characters, fontFamily } = element.text
    if (PRIVATE_USE.test(characters)) return 'icon-font'
    if (ICON_FAMILIES.test(fontFamily)) return 'icon-font'
  }

  if (element.kind === 'vector' && element.vector) {
    // Either kind of geometry is renderable: fills clip to fillGeometry, and
    // strokeGeometry arrives already outlined into a fillable region. Only a
    // node with neither has nothing to draw.
    const hasGeometry =
      element.vector.fillPaths.length > 0 || element.vector.strokePaths.length > 0
    if (!hasGeometry) return 'no-geometry'
  }

  return null
}

/** Node types that never contribute pixels of their own. */
const PASSTHROUGH = new Set(['GROUP', 'SECTION', 'CANVAS', 'DOCUMENT'])
const VECTOR_TYPES = new Set([
  'VECTOR',
  'BOOLEAN_OPERATION',
  'STAR',
  'LINE',
  'REGULAR_POLYGON',
])

export interface NormalizeOptions {
  sceneId: string
  images: Record<string, string>
}

export function normalizeScene(root: any, options: NormalizeOptions): Scene {
  const { images } = options
  const warnings: string[] = []
  const elements: Element[] = []
  const fonts = new Map<string, FontRef>()

  const rootSize = root.size ?? {
    x: root.absoluteBoundingBox?.width ?? 0,
    y: root.absoluteBoundingBox?.height ?? 0,
  }
  const width = Math.round(rootSize.x ?? 0)
  const height = Math.round(rootSize.y ?? 0)

  if (!width || !height) {
    warnings.push('The linked node reports a zero size. Link a frame or component, not a page.')
  }

  let z = 0
  let maskCount = 0

  const walk = (
    node: any,
    parentMatrix: Matrix,
    parentOpacity: number,
    parentClip: Rect | null,
    path: string[],
    isRoot: boolean,
  ): void => {
    if (!node || node.visible === false) return

    // Root establishes the scene's coordinate space, so it contributes no
    // transform of its own — everything below comes out in root-local coords.
    const local = isRoot ? IDENTITY : toMatrix(node.relativeTransform)
    let matrix = multiply(parentMatrix, local)

    const size = node.size ?? {
      x: node.absoluteBoundingBox?.width ?? 0,
      y: node.absoluteBoundingBox?.height ?? 0,
    }
    const w = size.x ?? 0
    const h = size.y ?? 0

    // Nodes without a transform (rare, some imported content) still have an
    // absolute box; fall back to it rather than dropping the layer.
    if (!isRoot && !node.relativeTransform && node.absoluteBoundingBox && root.absoluteBoundingBox) {
      matrix = [
        [1, 0, node.absoluteBoundingBox.x - root.absoluteBoundingBox.x],
        [0, 1, node.absoluteBoundingBox.y - root.absoluteBoundingBox.y],
      ]
    }

    const [[a, c, tx], [b, d, ty]] = matrix
    // Figma rotates about the node's local origin; CSS rotates about the box
    // centre. Convert by placing an unrotated box centred on the mapped centre.
    const centerX = tx + a * (w / 2) + c * (h / 2)
    const centerY = ty + b * (w / 2) + d * (h / 2)
    const rotation = Math.atan2(b, a)

    const rect: Rect = { x: centerX - w / 2, y: centerY - h / 2, w, h }
    const opacity = parentOpacity * (node.opacity ?? 1)

    if (node.isMask) {
      // Masks would need a real clipping path per element; skipping keeps the
      // scene honest rather than rendering the mask shape as if it were art.
      maskCount++
      return
    }

    const nextPath = isRoot ? path : [...path, node.name ?? node.type]
    // Clipping frames constrain descendants; we intersect boxes rather than
    // nesting DOM so every element stays independently animatable.
    const nextClip =
      !isRoot && node.clipsContent && rotation === 0 ? intersectRect(parentClip, rect) : parentClip

    const emits = !isRoot && !PASSTHROUGH.has(node.type)

    if (emits) {
      const isVector = VECTOR_TYPES.has(node.type)
      const isText = node.type === 'TEXT'
      const fills = (node.fills ?? [])
        .map((f: any) => convertPaint(f, images))
        .filter(Boolean) as Paint[]
      const strokes = (node.strokes ?? [])
        .map((f: any) => convertPaint(f, images))
        .filter(Boolean) as Paint[]

      const element: Element = {
        id: node.id,
        name: node.name ?? node.type,
        kind: isText ? 'text' : isVector ? 'vector' : 'box',
        figmaType: node.type,
        path: nextPath,
        z: z++,
        rect,
        rotation,
        opacity,
        blendMode: node.blendMode ?? 'PASS_THROUGH',
        radius: cornerRadii(node),
        isEllipse: node.type === 'ELLIPSE',
        fills,
        strokes,
        strokeWeight: node.strokeWeight ?? 0,
        strokeAlign: node.strokeAlign ?? 'INSIDE',
        dashPattern: node.strokeDashes ?? [],
        effects: convertEffects(node.effects),
        clip: parentClip,
      }

      if (isText) {
        element.text = buildText(node, images)
        const key = `${element.text.fontFamily}|${element.text.fontWeight}|${element.text.italic}`
        if (!fonts.has(key)) {
          fonts.set(key, {
            family: element.text.fontFamily,
            weight: element.text.fontWeight,
            italic: element.text.italic,
          })
        }
        for (const seg of element.text.segments ?? []) {
          const segFamily = seg.fontFamily ?? element.text.fontFamily
          const segWeight = seg.fontWeight ?? element.text.fontWeight
          const segItalic = seg.italic ?? element.text.italic
          const segKey = `${segFamily}|${segWeight}|${segItalic}`
          if (!fonts.has(segKey)) {
            fonts.set(segKey, { family: segFamily, weight: segWeight, italic: segItalic })
          }
        }
      }

      if (isVector) {
        element.vector = {
          fillPaths: convertPaths(node.fillGeometry),
          strokePaths: convertPaths(node.strokeGeometry),
        }
      }

      const reason = needsImageFallback(element)
      if (reason) element.fallbackReason = reason

      elements.push(element)
    }

    for (const child of node.children ?? []) {
      walk(child, matrix, opacity, nextClip, nextPath, false)
    }
  }

  walk(root, IDENTITY, 1, null, [], true)

  if (maskCount > 0) {
    warnings.push(
      `${maskCount} mask layer${maskCount === 1 ? '' : 's'} skipped. Flatten masks in Figma for exact output.`,
    )
  }

  const background = (root.fills ?? [])
    .map((f: any) => convertPaint(f, images))
    .filter(Boolean) as Paint[]

  return {
    id: options.sceneId,
    name: root.name ?? 'Frame',
    width,
    height,
    background,
    radius: cornerRadii(root),
    elements,
    fonts: [...fonts.values()],
    warnings,
  }
}
