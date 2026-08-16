/**
 * A built-in before/after pair.
 *
 * Serves two purposes: it gives the empty state something to press, and it
 * exercises every branch of the engine that's hard to guarantee from a given
 * Figma file - a renamed layer, changed copy, a gradient replacing a solid, a
 * resized container, a removed row and an added one.
 */

import type { Element, Paint, RGBA, Scene } from './types'

const hex = (value: string, alpha = 1): RGBA => {
  const n = parseInt(value.replace('#', ''), 16)
  return {
    r: ((n >> 16) & 255) / 255,
    g: ((n >> 8) & 255) / 255,
    b: (n & 255) / 255,
    a: alpha,
  }
}

const solid = (color: string, alpha = 1): Paint => ({
  kind: 'solid',
  color: hex(color, alpha),
  opacity: 1,
  blendMode: 'NORMAL',
})

const gradient = (from: string, to: string): Paint => ({
  kind: 'linear',
  stops: [
    { position: 0, color: hex(from) },
    { position: 1, color: hex(to) },
  ],
  from: { x: 0, y: 0 },
  to: { x: 1, y: 1 },
  opacity: 1,
  blendMode: 'NORMAL',
})

let counter = 0

export interface Spec {
  name: string
  x: number
  y: number
  w: number
  h: number
  fills?: Paint[]
  radius?: number
  text?: string
  size?: number
  weight?: number
  color?: string
  shadow?: [number, number, number, number, string, number]
  align?: 'LEFT' | 'CENTER' | 'RIGHT'
  /** Absolute letter-spacing in px. Omit to keep the size-relative default. */
  tracking?: number
  /**
   * SVG path data in the spec's own local coordinates. Emits a real vector
   * element, so shapes the box model can't express - an arrow cursor, say -
   * morph through the same pipeline as everything else instead of being
   * approximated by a rounded rectangle.
   */
  path?: string
}

function element(spec: Spec, z: number): Element {
  const isText = spec.text !== undefined
  const isVector = spec.path !== undefined
  return {
    id: `demo-${counter++}`,
    name: spec.name,
    kind: isText ? 'text' : isVector ? 'vector' : 'box',
    figmaType: isText ? 'TEXT' : isVector ? 'VECTOR' : 'FRAME',
    path: ['Card'],
    z,
    rect: { x: spec.x, y: spec.y, w: spec.w, h: spec.h },
    rotation: 0,
    opacity: 1,
    blendMode: 'PASS_THROUGH',
    radius: [spec.radius ?? 0, spec.radius ?? 0, spec.radius ?? 0, spec.radius ?? 0],
    isEllipse: false,
    fills: isText ? [solid(spec.color ?? '#111318')] : (spec.fills ?? []),
    vector: isVector
      ? { fillPaths: [{ d: spec.path!, windingRule: 'NONZERO' }], strokePaths: [] }
      : undefined,
    strokes: [],
    strokeWeight: 0,
    strokeAlign: 'INSIDE',
    dashPattern: [],
    effects: spec.shadow
      ? [
          {
            kind: 'drop-shadow',
            offset: { x: spec.shadow[0], y: spec.shadow[1] },
            radius: spec.shadow[2],
            spread: spec.shadow[3],
            color: hex(spec.shadow[4], spec.shadow[5]),
          },
        ]
      : [],
    clip: null,
    text: isText
      ? {
          characters: spec.text!,
          fontFamily: 'Inter',
          fontStyle: '',
          fontWeight: spec.weight ?? 400,
          italic: false,
          fontSize: spec.size ?? 14,
          letterSpacing: spec.tracking ?? (spec.size ?? 14) * -0.011,
          lineHeight: (spec.size ?? 14) * 1.4,
          textAlign: spec.align ?? 'LEFT',
          verticalAlign: 'CENTER',
          textCase: 'ORIGINAL',
          decoration: 'NONE',
          autoWidth: false,
        }
      : undefined,
  }
}

function scene(
  id: string,
  name: string,
  background: string | null,
  specs: Spec[],
  size?: { width: number; height: number },
): Scene {
  return {
    id,
    name,
    width: size?.width ?? 720,
    height: size?.height ?? 460,
    background: background ? [solid(background)] : [],
    radius: [0, 0, 0, 0],
    elements: specs.map(element),
    fonts: [
      { family: 'Inter', weight: 400, italic: false },
      { family: 'Inter', weight: 500, italic: false },
      { family: 'Inter', weight: 600, italic: false },
    ],
    warnings: [],
  }
}

/**
 * The billing sample, and the default `pnpm smoke` still exports.
 *
 * Before stays the older stacked card on purpose: the morph is the redesign.
 * After is authored in morphyn's own surface language so the destination is a
 * designed screen, not a dark restyle of the same three rows.
 */
export function demoScenes(): { before: Scene; after: Scene } {
  counter = 0

  const before = scene('demo:before', 'Billing v1', '#eef0f4', [
    { name: 'Card', x: 96, y: 60, w: 528, h: 340, fills: [solid('#ffffff')], radius: 8,
      shadow: [0, 1, 3, 0, '#0b1020', 0.1] },
    { name: 'Title', x: 128, y: 92, w: 300, h: 28, text: 'Billing', size: 20, weight: 600 },
    { name: 'Subtitle', x: 128, y: 120, w: 380, h: 20, text: 'Manage your plan', size: 13,
      color: '#6b7280' },

    { name: 'Row 1', x: 128, y: 164, w: 464, h: 56, fills: [solid('#f6f7f9')], radius: 6 },
    { name: 'Row 1 Label', x: 146, y: 178, w: 240, h: 20, text: 'Pro plan', size: 14, weight: 500 },
    { name: 'Row 1 Value', x: 470, y: 178, w: 104, h: 20, text: '$24/mo', size: 14,
      color: '#6b7280' },

    { name: 'Row 2', x: 128, y: 230, w: 464, h: 56, fills: [solid('#f6f7f9')], radius: 6 },
    { name: 'Row 2 Label', x: 146, y: 244, w: 240, h: 20, text: 'Seats', size: 14, weight: 500 },
    { name: 'Row 2 Value', x: 470, y: 244, w: 104, h: 20, text: '12', size: 14, color: '#6b7280' },

    { name: 'Legacy note', x: 128, y: 300, w: 300, h: 18, text: 'Renews 1 Sept', size: 12,
      color: '#9aa1ad' },
    { name: 'CTA', x: 468, y: 296, w: 124, h: 38, fills: [solid('#111318')], radius: 6 },
    { name: 'CTA Label', x: 468, y: 296, w: 124, h: 38, text: 'Upgrade', size: 13, weight: 500,
      color: '#ffffff', align: 'CENTER' },
  ])

  /*
   * Hierarchy, not another card-stack: the plan and price are the one dominant
   * read, seats collapse into a track, invoice is caption-level. Colours are
   * the studio tokens so this screen is a sibling of the chrome around it.
   */
  const after = scene('demo:after', 'Billing v2', '#0e0e0d', [
    // Renamed from "Card" to test name-independent matching.
    // Card hugs the stack: 32px pad, last line ends ~32px above the floor.
    { name: 'Surface', x: 68, y: 82, w: 584, h: 296, fills: [solid('#171716')], radius: 22 },
    { name: 'Title', x: 100, y: 114, w: 280, h: 38, text: 'Pro', size: 32, weight: 600,
      color: '#f6f4f1', tracking: -0.58 },
    { name: 'Subtitle', x: 244, y: 218, w: 160, h: 16, text: 'Billed monthly', size: 12,
      color: '#8a8781' },

    // The old filled row becomes the rule under the hero, so the stack dies
    // in the morph instead of being restyled in place.
    { name: 'Row 1', x: 100, y: 246, w: 520, h: 1, fills: [solid('#ffffff', 0.08)] },
    { name: 'Row 1 Label', x: 100, y: 218, w: 132, h: 16, text: 'Current plan', size: 12,
      weight: 500, color: '#8a8781' },
    { name: 'Row 1 Value', x: 100, y: 162, w: 140, h: 52, text: '$24', size: 46, weight: 600,
      color: '#f6f4f1', tracking: -2.07 },

    { name: 'Row 2', x: 100, y: 288, w: 520, h: 4, fills: [solid('#2a2928')], radius: 999 },
    { name: 'Row 2 Label', x: 100, y: 262, w: 200, h: 18, text: 'Seats', size: 13, weight: 500,
      color: '#a9a69f' },
    { name: 'Row 2 Value', x: 456, y: 262, w: 164, h: 18, text: '18 of 20', size: 13,
      weight: 500, color: '#f6f4f1', align: 'RIGHT' },

    { name: 'Legacy note', x: 100, y: 326, w: 200, h: 18, text: '1 Sept', size: 14,
      weight: 500, color: '#f6f4f1' },

    { name: 'Price unit', x: 244, y: 180, w: 56, h: 22, text: '/mo', size: 16,
      color: '#8a8781' },
    { name: 'Track fill', x: 100, y: 288, w: 468, h: 4, fills: [solid('#b9a2ff')], radius: 999 },
    { name: 'Invoice label', x: 100, y: 308, w: 200, h: 16, text: 'Next invoice', size: 12,
      color: '#8a8781' },
    { name: 'Invoice amount', x: 456, y: 312, w: 164, h: 28, text: '$24.00', size: 14,
      weight: 500, color: '#f6f4f1', align: 'RIGHT' },

    // Solid Upgrade becomes a lit pill, which also keeps the paint-kind morph
    // the smoke clip is meant to exercise. Type is sized to the 40px pill.
    { name: 'CTA', x: 448, y: 114, w: 172, h: 40, fills: [gradient('#b9a2ff', '#cbb9ff')],
      radius: 999 },
    { name: 'CTA Label', x: 448, y: 114, w: 172, h: 40, text: 'Manage', size: 16, weight: 500,
      color: '#14101f', align: 'CENTER' },
  ])

  return { before, after }
}

/**
 * icon1 -> icon2 from Figma file ztx52OBg0lWkQbefXFb7QN, nodes 8417:151 / 8417:154.
 *
 * The two marks share a command structure, so the engine tweens the path
 * instead of crossfading two bitmaps. The plate is the rounded field behind
 * the hole; the scene canvas is larger so the film's own radius does not clip
 * the 200px icon corners.
 */
const LOGO1_MARK =
  'M860.176 491.798C681.112 675.588 836.838 694.551 755.152 777.694C673.466 860.838 592.752 885.634 478.003 885.634C363.254 885.634 193.316 932.038 123.299 860.078C52.3104 789.09 94.3711 611.407 94.3711 491.798C94.3711 372.188 129.866 276.889 200.854 205.901C270.871 133.941 335.3 83.0779 492.3 103.578C649.3 124.078 573.563 275.968 673.466 312.383C753.23 341.457 1039.24 308.007 860.176 491.798ZM333.594 671.213C368.602 713.027 416.739 733.935 478.003 733.935C539.267 733.935 586.918 713.027 620.953 671.213C655.962 628.425 673.466 568.62 673.466 491.798C673.466 414.975 540.3 615.078 422.8 491.798C355.3 349.078 539.267 249.661 478.003 249.661C416.739 249.661 368.602 270.568 333.594 312.383C299.558 354.198 282.54 414.003 282.54 491.798C282.54 569.593 299.558 629.398 333.594 671.213Z'

const LOGO2_MARK =
  'M852.876 507.22C673.812 691.01 829.538 709.973 747.852 793.116C666.166 876.26 585.452 901.056 470.703 901.056C355.954 901.056 263.571 865.077 193.555 793.116C122.566 722.128 87.0713 626.83 87.0713 507.22C87.0713 387.61 122.566 292.311 193.555 221.323C263.571 149.363 356.926 98.8281 470.703 98.9455C584.48 99.063 588.143 103.373 688.046 139.788C767.81 168.862 1031.94 323.43 852.876 507.22ZM326.294 686.635C361.302 728.449 409.439 749.357 470.703 749.357C531.968 749.357 579.618 728.449 613.654 686.635C648.662 643.847 666.166 584.042 666.166 507.22C666.166 430.398 648.662 371.079 613.654 329.264C579.618 286.477 531.968 265.083 470.703 265.083C409.439 265.083 361.302 285.991 326.294 327.805C292.258 369.62 275.241 429.425 275.241 507.22C275.241 585.015 292.258 644.82 326.294 686.635Z'

export function logoScenes(): { before: Scene; after: Scene } {
  counter = 0

  const canvas = { width: 1200, height: 1200 }
  const plate = (color: string): Spec => ({
    name: 'Plate',
    x: 100,
    y: 100,
    w: 1000,
    h: 1000,
    fills: [solid(color)],
    radius: 200,
  })
  const mark = (d: string): Spec => ({
    name: 'Mark',
    x: 100,
    y: 100,
    w: 1000,
    h: 1000,
    fills: [solid('#ffffff')],
    path: d,
  })

  // Fills are the exported frame colours, not studio tokens: this pair is the
  // Figma artwork, and substituting the accent would invent a third mark.
  // No scene plate: the coral/indigo fields are the Figma layers. Anything
  // behind them is the film background the user sets in Settings.
  const before = scene('demo:logos:before', 'icon1', null, [
    plate('#FE999B'),
    mark(LOGO1_MARK),
  ], canvas)
  const after = scene('demo:logos:after', 'icon2', null, [
    plate('#5237E6'),
    mark(LOGO2_MARK),
  ], canvas)

  return { before, after }
}

export type DemoSample = 'logos' | 'billing'

export function sampleScenes(id: DemoSample): { before: Scene; after: Scene } {
  return id === 'logos' ? logoScenes() : demoScenes()
}

/**
 * An abstract skeleton pair for previewing motion presets.
 *
 * Deliberately wordless. The preview's job is to show *how* things move, and
 * real copy would pull the eye into reading instead of watching. Every kind of
 * change the choreographer handles is represented once: something travels,
 * something resizes, something recolours, one bar leaves and one arrives.
 */
export function skeletonScenes(): { before: Scene; after: Scene } {
  counter = 0

  const bar = (name: string, x: number, y: number, w: number, h: number, color: string): Spec => ({
    name,
    x,
    y,
    w,
    h,
    fills: [solid(color)],
    radius: Math.min(h / 2, 6),
  })

  // Both layouts are centred on the same 268x124 canvas: content height is
  // summed and the remainder split evenly top and bottom. Eyeballing the
  // offsets left the composition sitting high in its window.
  const before: Scene = {
    ...scene('preview:before', 'Before', '#e9ebf0', [
      bar('Head', 22, 18, 108, 12, '#aab0bd'),
      bar('Sub', 22, 38, 62, 8, '#c4c9d3'),
      bar('Row 1', 22, 58, 172, 20, '#d3d7de'),
      bar('Row 2', 22, 86, 172, 20, '#d3d7de'),
      bar('Leaving', 202, 58, 44, 20, '#d3d7de'),
    ]),
    width: 268,
    height: 124,
  }

  const after: Scene = {
    ...scene('preview:after', 'After', '#131314', [
      bar('Head', 22, 15, 142, 14, '#6f7686'),
      bar('Sub', 22, 37, 90, 8, '#4d5361'),
      bar('Row 1', 22, 57, 224, 22, '#252a33'),
      bar('Row 2', 22, 87, 224, 22, '#252a33'),
      bar('Arriving', 176, 15, 70, 14, '#7c5cf0'),
    ]),
    width: 268,
    height: 124,
  }

  return { before, after }
}

/**
 * The empty state's animation: the Frames section doing its own job.
 *
 * Five beats, not a pair. The thing worth showing is an order of operations —
 * paste one link, paste the other, the action appears, it gets clicked — and a
 * single before/after collapses all of that into one dissolve.
 *
 * Beats four and five are separate on purpose. A button that appears already
 * pressed reads as a glitch; the press has to be its own moment, with the
 * cursor arriving first and the button compressing under it.
 */
export function framesScenes(theme: 'dark' | 'light'): Scene[] {
  counter = 0

  const dark = theme === 'dark'
  const P = {
    bg: dark ? '#131314' : '#f4f2ee',
    field: dark ? '#1c1c1f' : '#e9e7e1',
    fieldFull: dark ? '#232326' : '#ffffff',
    label: dark ? '#4e4e55' : '#b3b0a8',
    link: dark ? '#8b8b93' : '#6b6862',
    accent: '#7c5cf0',
    accentPressed: '#6849d8',
    onAccent: '#ffffff',
    cursor: dark ? '#f6f4f1' : '#1c1b1a',
  }

  /**
   * One margin, used on the sides and under the action alike. The button is the
   * last thing in the raised layout, so its bottom edge is what the eye reads
   * as the frame's padding — it has to match the sides or the composition looks
   * bottom-heavy no matter what the sides do.
   */
  const M = 12
  const W = 190
  const H = 92
  const FIELD_W = W - M * 2

  const box = (
    name: string,
    x: number,
    y: number,
    w: number,
    h: number,
    color: string,
    radius = 7,
  ): Spec => ({ name, x, y, w, h, fills: [solid(color)], radius })

  const label = (name: string, y: number, w: number): Spec =>
    box(name, M, y, w, 4, P.label, 2)

  const link = (name: string, y: number, text: string): Spec => ({
    name,
    x: M + 7,
    y,
    w: FIELD_W - 14,
    h: 8,
    text,
    size: 6.5,
    color: P.link,
  })

  /** A pointer, drawn as a real path so it morphs like any other layer. */
  const cursor = (x: number, y: number, scale = 1): Spec => ({
    name: 'Cursor',
    x,
    y,
    w: 9 * scale,
    h: 13 * scale,
    fills: [solid(P.cursor)],
    path: `M0 0 L0 ${11.2 * scale} L${2.9 * scale} ${8.6 * scale} L${4.8 * scale} ${13.1 * scale} L${6.9 * scale} ${12.2 * scale} L${5.1 * scale} ${7.9 * scale} L${8.8 * scale} ${7.7 * scale} Z`,
  })

  const make = (step: number, name: string, specs: Spec[]): Scene => ({
    ...scene(`frames:${theme}:${step}`, name, P.bg, specs),
    width: W,
    height: H,
  })

  /** Resting: two fields, top margin and bottom margin both M. */
  const resting = (filled: 0 | 1 | 2) => [
    label('Before label', M, 22),
    box('Before field', M, 21, FIELD_W, 22, filled >= 1 ? P.fieldFull : P.field, 8),
    label('After label', 49, 18),
    box('After field', M, 58, FIELD_W, 22, filled >= 2 ? P.fieldFull : P.field, 8),
  ]

  const empty = make(0, 'Empty', resting(0))

  const first = make(1, 'First link', [
    ...resting(1),
    link('Before link', 28, 'figma.com/design/…?node-id=1-234'),
  ])

  const both = make(2, 'Both links', [
    ...resting(2),
    link('Before link', 28, 'figma.com/design/…?node-id=1-234'),
    link('After link', 65, 'figma.com/design/…?node-id=5-678'),
  ])

  /**
   * The fields travel up and the action arrives. The first field runs past the
   * top edge rather than stopping short of it, so the move reads as the view
   * scrolling rather than boxes sliding around inside a fixed frame.
   *
   * The button's bottom edge sits exactly M from the canvas floor, matching the
   * sides.
   */
  const BUTTON_H = 20
  const BUTTON_Y = H - M - BUTTON_H

  const raised = (pressed: boolean) => [
    // The label travels with its field rather than being dropped. Leaving it
    // out orphaned it, and the matcher then paired it with whatever scored
    // best among the unmatched — which in dark was the purple button, because
    // in OKLab that sits nearer to #4e4e55 than to light's #b3b0a8. The button
    // morphed out of a label in one theme and entered cleanly in the other.
    label('Before label', -24, 22),
    // Far enough up that only the field's rounded bottom edge remains. With no
    // gradient to soften it, the cut has to land on the field's body — halfway
    // through a line of type reads as broken rather than as scrolled.
    box('Before field', M, -15, FIELD_W, 20, P.fieldFull, 8),
    link('Before link', -9, 'figma.com/design/…?node-id=1-234'),
    label('After label', 18, 18),
    box('After field', M, 27, FIELD_W, 20, P.fieldFull, 8),
    link('After link', 33, 'figma.com/design/…?node-id=5-678'),
    // The press is real geometry: the button loses 2px on every edge and
    // darkens, so it compresses under the cursor instead of just tinting.
    // ~0.97 of full width, matching the press scale the standards specify for a
    // real button, plus a darker fill so the compression is not the only cue.
    pressed
      ? box('Generate', M + 3, BUTTON_Y + 1, FIELD_W - 6, BUTTON_H - 2, P.accentPressed, 9)
      : box('Generate', M, BUTTON_Y, FIELD_W, BUTTON_H, P.accent, 10),
    {
      name: 'Generate label',
      x: M,
      y: BUTTON_Y + (pressed ? 7 : 6),
      w: FIELD_W,
      h: 8,
      text: 'Generate',
      size: 6.5,
      weight: 500,
      color: P.onAccent,
      align: 'CENTER' as const,
    },
    // The cursor compresses on the same beat and by a comparable amount, so the
    // two read as one gesture rather than a button that happens to twitch.
    pressed ? cursor(97, BUTTON_Y + 7, 0.88) : cursor(99, BUTTON_Y + 9),
  ]

  // Down and back up are two beats, not one. Without the release the button
  // would still be compressed as it morphed away, which reads as the press
  // never finishing rather than as a click.
  return [
    empty,
    first,
    both,
    make(3, 'Action', raised(false)),
    make(4, 'Press', raised(true)),
    make(5, 'Release', raised(false)),
  ]
}
