/**
 * The stage: draws one sampled Frame.
 *
 * Every node is the same shape of thing — a positioned box carrying background
 * layers — whether it started life as a rectangle, a gradient card or a vector
 * icon. Vectors get their silhouette from `clip-path: path()` rather than a
 * separate SVG pipeline, which means gradient fills, stroke paints and shape
 * morphing all reuse one code path instead of three that drift apart.
 */

import { memo, useMemo } from 'react'
import type { CSSProperties } from 'react'
import type { Frame, RenderNode } from '../engine/timeline'
import type { Rect, TextSpec, VectorPath } from '../engine/types'
import {
  backdropFilterFor,
  blendMode,
  boxShadow,
  filterFor,
  hasGradientFill,
  paintsToBackground,
  textColor,
} from './paint'

function radiusCss(radius: [number, number, number, number], isEllipse: boolean): string {
  if (isEllipse) return '50%'
  const [tl, tr, br, bl] = radius
  if (tl === tr && tr === br && br === bl) return tl ? `${tl}px` : '0'
  return `${tl}px ${tr}px ${br}px ${bl}px`
}

/** Combine a set of paths into one clip-path, preserving the winding rule. */

function textCase(value: TextSpec['textCase']): CSSProperties['textTransform'] {
  switch (value) {
    case 'UPPER':
      return 'uppercase'
    case 'LOWER':
      return 'lowercase'
    case 'TITLE':
      return 'capitalize'
    default:
      return 'none'
  }
}

function justifyFor(align: TextSpec['verticalAlign']): CSSProperties['justifyContent'] {
  return align === 'CENTER' ? 'center' : align === 'BOTTOM' ? 'flex-end' : 'flex-start'
}

function TextContent({ text }: { text: TextSpec }) {
  if (!text.segments?.length) return <>{text.characters}</>
  return (
    <>
      {text.segments.map((seg, i) => (
        <span
          key={i}
          style={{
            fontFamily: seg.fontFamily ? `"${seg.fontFamily}"` : undefined,
            fontWeight: seg.fontWeight,
            fontStyle: seg.italic ? 'italic' : undefined,
            fontSize: seg.fontSize ? `${seg.fontSize}px` : undefined,
            letterSpacing: seg.letterSpacing != null ? `${seg.letterSpacing}px` : undefined,
            textDecoration:
              seg.decoration === 'UNDERLINE'
                ? 'underline'
                : seg.decoration === 'STRIKETHROUGH'
                  ? 'line-through'
                  : undefined,
            color: seg.fills ? textColor(seg.fills) : undefined,
          }}
        >
          {seg.text}
        </span>
      ))}
    </>
  )
}

/** A mask id has to be a valid URL fragment, and node keys are not. */
function maskId(key: string): string {
  return `m${key.replace(/[^A-Za-z0-9_-]/g, '_')}`
}

function fillRule(rule: VectorPath['windingRule']): 'evenodd' | 'nonzero' {
  return rule === 'EVENODD' ? 'evenodd' : 'nonzero'
}

const Node = memo(function Node({ node }: { node: RenderNode }) {
  const { rect, text } = node
  // A Figma-rendered stand-in wins over text or vector content: it exists
  // precisely because those could not be reproduced.
  const fallback = node.imageFallback
  const w = Math.max(0, rect.w)
  const h = Math.max(0, rect.h)

  /*
   * Fill and stroke geometry are separate silhouettes and both have to be
   * drawn. An outlined icon — a document outline, a chevron, most icon sets —
   * has *no* fill paths at all, only stroke paths. Reading `fill` alone left
   * those nodes with no silhouette, so they fell through to the generic
   * rectangular stroke ring and rendered as an empty box the size of the
   * icon's bounds.
   *
   * Figma's strokeGeometry is already outlined into a fillable region, so it
   * paints with the stroke paints rather than needing a stroke width.
   */
  const isVector =
    node.kind === 'vector' &&
    !!(node.vectorPaths?.fill.length || node.vectorPaths?.stroke.length)
  const shadow = boxShadow(node.effects, node.strokes, node.strokeWeight, node.strokeAlign)

  // Vectors can't take a box-shadow that follows their silhouette, so their
  // shadows become filter drop-shadows instead.
  const vectorShadow = isVector
    ? node.effects
        .filter((e) => e.kind === 'drop-shadow')
        .map((e) =>
          e.kind === 'drop-shadow'
            ? `drop-shadow(${e.offset.x}px ${e.offset.y}px ${Math.max(0, e.radius / 2)}px rgb(${Math.round(e.color.r * 255)} ${Math.round(e.color.g * 255)} ${Math.round(e.color.b * 255)} / ${e.color.a}))`
            : '',
        )
        .join(' ')
    : ''

  const filter = [filterFor(node.effects, node.blur), vectorShadow].filter(Boolean).join(' ')
  const backdrop = backdropFilterFor(node.effects)

  const container: CSSProperties = {
    position: 'absolute',
    left: 0,
    top: 0,
    width: `${w}px`,
    height: `${h}px`,
    transformOrigin: `${w / 2}px ${h / 2}px`,
    transform:
      `translate3d(${(rect.x + node.offset.x).toFixed(3)}px, ${(rect.y + node.offset.y).toFixed(3)}px, 0)` +
      (node.rotation ? ` rotate(${node.rotation.toFixed(5)}rad)` : '') +
      (node.scale !== 1 ? ` scale(${node.scale.toFixed(5)})` : ''),
    opacity: node.opacity,
    filter: filter || undefined,
    backdropFilter: backdrop || undefined,
    mixBlendMode:
      node.blendMode && node.blendMode !== 'PASS_THROUGH' && node.blendMode !== 'NORMAL'
        ? (blendMode(node.blendMode) as CSSProperties['mixBlendMode'])
        : undefined,
    borderRadius: isVector ? undefined : radiusCss(node.radius, node.isEllipse),
    boxShadow: isVector ? undefined : shadow || undefined,
    // Vectors clip per layer below, since fill and stroke are different shapes.
    clipPath: undefined,
    // Only promote what actually needs its own layer; a layer per node costs
    // GPU memory and slows the whole stage down.
    willChange: node.blur > 0.01 || node.scale !== 1 ? 'transform, opacity, filter' : undefined,
  }

  const box: Rect = { x: 0, y: 0, w, h }

  /*
   * Inline SVG, not an <img>. The stage scales the whole scene with a
   * transform, and a raster image inside a scaled layer is upscaled as a
   * bitmap rather than re-rendered — which is what left icon edges hard while
   * the surrounding vector chrome stayed smooth. Inline markup participates in
   * the same rasterization pass as everything else.
   */
  if (node.vectorSvg) {
    return (
      <div
        style={container}
        data-name={node.name}
        data-kind="vector"
        data-source="figma-svg"
        // Sanitized server-side before it reaches the document.
        dangerouslySetInnerHTML={{ __html: node.vectorSvg }}
      />
    )
  }

  if (fallback) {
    return (
      <div style={container} data-name={node.name} data-kind={node.kind} data-fallback="true">
        <img
          src={fallback}
          alt=""
          draggable={false}
          style={{
            display: 'block',
            width: '100%',
            height: '100%',
            // Figma renders the node at its own bounds, so the image is already
            // the right shape; `fill` keeps it that way under a morph that
            // changes the box's aspect rather than letterboxing it.
            objectFit: 'fill',
          }}
        />
      </div>
    )
  }

  if (isVector) {
    const strokeBg = node.strokes.length ? paintsToBackground(node.strokes, box) : null
    /*
     * Masks, not clip-path.
     *
     * `clip-path: path()` is a binary in/out test, so every diagonal and curve
     * comes back stair-stepped — which is why outlined icons read as sharp next
     * to their filled siblings, whose edges are mostly axis-aligned and hide it.
     * An SVG <mask> is an alpha channel instead, so the same silhouette
     * antialiases. Everything else about the paint pipeline is unchanged: the
     * layers underneath still carry gradients, image fills and the animated
     * colour, which is what a flattened <path fill> would have thrown away.
     */
    const uid = maskId(node.key)
    const fillMask = node.vectorPaths?.fill?.length ? `${uid}-f` : null
    const strokeMask = node.vectorPaths?.stroke?.length ? `${uid}-s` : null

    return (
      <div style={container} data-name={node.name} data-kind="vector">
        <svg
          width="0"
          height="0"
          aria-hidden="true"
          style={{ position: 'absolute', pointerEvents: 'none' }}
        >
          <defs>
            {fillMask ? (
              <mask id={fillMask}>
                {node.vectorPaths!.fill.map((p, i) => (
                  <path key={i} d={p.d} fill="#fff" fillRule={fillRule(p.windingRule)} />
                ))}
              </mask>
            ) : null}
            {strokeMask ? (
              <mask id={strokeMask}>
                {node.vectorPaths!.stroke.map((p, i) => (
                  <path key={i} d={p.d} fill="#fff" fillRule={fillRule(p.windingRule)} />
                ))}
              </mask>
            ) : null}
          </defs>
        </svg>
        {fillMask
          ? node.fillLayers.map((layer, i) => {
              const bg = paintsToBackground(layer.paints, box)
              return (
                <div
                  key={`f${i}`}
                  style={{
                    position: 'absolute',
                    inset: 0,
                    opacity: layer.opacity,
                    mask: `url(#${fillMask})`,
                    WebkitMask: `url(#${fillMask})`,
                    backgroundImage: bg.backgroundImage || undefined,
                    backgroundSize: bg.backgroundSize || undefined,
                    backgroundPosition: bg.backgroundPosition || undefined,
                    backgroundRepeat: bg.backgroundRepeat || undefined,
                    backgroundBlendMode: bg.backgroundBlendMode || undefined,
                  }}
                />
              )
            })
          : null}
        {strokeMask && strokeBg ? (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              mask: `url(#${strokeMask})`,
              WebkitMask: `url(#${strokeMask})`,
              backgroundImage: strokeBg.backgroundImage || undefined,
              backgroundSize: strokeBg.backgroundSize || undefined,
              backgroundPosition: strokeBg.backgroundPosition || undefined,
              backgroundRepeat: strokeBg.backgroundRepeat || undefined,
            }}
          />
        ) : null}
      </div>
    )
  }

  return (
    <div style={container} data-name={node.name} data-kind={node.kind}>
      {node.fillLayers.map((layer, i) => {
        const bg = paintsToBackground(layer.paints, box)
        // Text fills paint the glyphs, not the box behind them.
        if (text) return null
        return (
          <div
            key={i}
            style={{
              position: 'absolute',
              inset: 0,
              opacity: layer.opacity,
              borderRadius: isVector ? undefined : 'inherit',
              backgroundImage: bg.backgroundImage || undefined,
              backgroundSize: bg.backgroundSize || undefined,
              backgroundPosition: bg.backgroundPosition || undefined,
              backgroundRepeat: bg.backgroundRepeat || undefined,
              backgroundBlendMode: bg.backgroundBlendMode || undefined,
            }}
          />
        )
      })}

      {text ? <TextLayer node={node} text={text} box={box} /> : null}
    </div>
  )
})

function TextLayer({ node, text, box }: { node: RenderNode; text: TextSpec; box: Rect }) {
  const paints = node.fillLayers[0]?.paints ?? []
  const gradientText = hasGradientFill(paints)
  const bg = gradientText ? paintsToBackground(paints, box) : null

  const style: CSSProperties = {
    position: 'absolute',
    inset: 0,
    display: 'flex',
    flexDirection: 'column',
    justifyContent: justifyFor(text.verticalAlign),
    fontFamily: `"${text.fontFamily}", system-ui, sans-serif`,
    fontSize: `${text.fontSize}px`,
    fontWeight: Math.round(text.fontWeight),
    fontStyle: text.italic ? 'italic' : 'normal',
    letterSpacing: `${text.letterSpacing}px`,
    lineHeight: text.lineHeight != null ? `${text.lineHeight}px` : 'normal',
    textAlign:
      text.textAlign === 'JUSTIFIED'
        ? 'justify'
        : (text.textAlign.toLowerCase() as CSSProperties['textAlign']),
    textTransform: textCase(text.textCase),
    textDecoration:
      text.decoration === 'UNDERLINE'
        ? 'underline'
        : text.decoration === 'STRIKETHROUGH'
          ? 'line-through'
          : 'none',
    // Figma auto-width text never wraps; fixed-width text does.
    whiteSpace: text.autoWidth ? 'pre' : 'pre-wrap',
    // Figma applies no hyphenation or overflow trimming by default.
    overflowWrap: 'break-word',
    color: gradientText ? 'transparent' : textColor(paints),
    ...(gradientText && bg
      ? {
          backgroundImage: bg.backgroundImage,
          backgroundSize: bg.backgroundSize,
          backgroundPosition: bg.backgroundPosition,
          backgroundRepeat: bg.backgroundRepeat,
          WebkitBackgroundClip: 'text',
          backgroundClip: 'text',
        }
      : null),
  }

  return (
    <div style={style}>
      <TextContent text={text} />
    </div>
  )
}

/** Ancestor clipping, expressed in scene coordinates. */
function ClipWrapper({ clip, children }: { clip: Rect; children: React.ReactNode }) {
  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        clipPath: `inset(${clip.y}px calc(100% - ${clip.x + clip.w}px) calc(100% - ${clip.y + clip.h}px) ${clip.x}px)`,
      }}
    >
      {children}
    </div>
  )
}

export interface StageProps {
  frame: Frame
  /** Scale applied to fit the stage into its container. */
  fit?: number
  /** Disables the camera push, e.g. under reduced motion. */
  disableCamera?: boolean
  /** Corner radius of the artboard, px, in unscaled scene units. */
  cardRadius?: number
  shadow?: boolean
  /** 0..1. Scales the whole shadow stack rather than swapping presets. */
  shadowAmount?: number
  className?: string
}

/**
 * A three-layer shadow scaled by one control.
 *
 * Real elevation is contact, mid and ambient together; scaling a single blur
 * just makes a smudge. Distance and opacity grow together so raising the amount
 * reads as lifting the artboard higher rather than as darkening the backdrop.
 */
function artboardShadow(amount: number): string {
  const a = Math.max(0, Math.min(1, amount))
  if (a === 0) return 'none'
  const round = (n: number) => Number(n.toFixed(3))
  return [
    `0 ${round(1 * a)}px ${round(2 * a)}px rgb(0 0 0 / ${round(0.5 * a)})`,
    `0 ${round(22 * a)}px ${round(51 * a)}px -${round(11 * a)}px rgb(0 0 0 / ${round(0.64 * a)})`,
    `0 ${round(87 * a)}px ${round(164 * a)}px -${round(44 * a)}px rgb(0 0 0 / ${round(0.82 * a)})`,
  ].join(', ')
}

export const Stage = memo(function Stage({
  frame,
  fit = 1,
  disableCamera = false,
  cardRadius = 0,
  shadow = false,
  shadowAmount = 0.55,
  className,
}: StageProps) {
  const background = useMemo(
    () =>
      frame.background.map((layer) => ({
        opacity: layer.opacity,
        css: paintsToBackground(layer.paints, {
          x: 0,
          y: 0,
          w: frame.width,
          h: frame.height,
        }),
      })),
    [frame.background, frame.width, frame.height],
  )

  const camera = disableCamera ? 1 : frame.cameraScale

  return (
    // The outer box occupies real layout space at the fitted size and carries
    // the artboard's own rounding and lift. The camera lives here too, as a
    // transform, so a push never changes the space the artboard takes up.
    <div
      className={className}
      style={{
        position: 'relative',
        width: `${frame.width * fit}px`,
        height: `${frame.height * fit}px`,
        borderRadius: `${cardRadius}px`,
        overflow: 'hidden',
        transform: camera === 1 ? undefined : `scale(${camera.toFixed(5)})`,
        transformOrigin: 'center center',
        boxShadow: shadow ? artboardShadow(shadowAmount) : undefined,
        // Isolation keeps blend modes inside the stage instead of reaching the
        // studio chrome behind it.
        isolation: 'isolate',
      }}
    >
      <div
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: `${frame.width}px`,
          height: `${frame.height}px`,
          transform: fit === 1 ? undefined : `scale(${fit.toFixed(5)})`,
          transformOrigin: 'top left',
          borderRadius: radiusCss(frame.radius, false),
          overflow: 'hidden',
        }}
      >
        {background.map((layer, i) => (
          <div
            key={i}
            style={{
              position: 'absolute',
              inset: 0,
              opacity: layer.opacity,
              backgroundImage: layer.css.backgroundImage || undefined,
              backgroundSize: layer.css.backgroundSize || undefined,
              backgroundPosition: layer.css.backgroundPosition || undefined,
              backgroundRepeat: layer.css.backgroundRepeat || undefined,
              backgroundBlendMode: layer.css.backgroundBlendMode || undefined,
            }}
          />
        ))}

        {frame.nodes.map((node) =>
          node.clip ? (
            <ClipWrapper key={node.key} clip={node.clip}>
              <Node node={node} />
            </ClipWrapper>
          ) : (
            <Node key={node.key} node={node} />
          ),
        )}
      </div>
    </div>
  )
})
