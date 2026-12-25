import { z } from 'zod';
import { NODE_TYPES } from './bsg';
import { COMPONENT_PACKAGES, COMPONENT_SYMBOLS, type ComponentPackage, type ComponentSymbol } from './component-symbols';

/**
 * Parts catalog (parts.v1): how each physical package is built from simple solids, so web and
 * Android draw the same 3D part without downloading models. Units are millimetres; the board top
 * is y = 0 (x right, y up, z towards the viewer). Every part has a name and a short explanation
 * (es/en) shown when the student taps it, and an `explode` offset for the exploded view (applied
 * × 0…1). `pads` are where traces reach the part on a board. Served as
 * `contracts/visual/parts.v1.json` (backend is the source of truth; clients never edit it).
 */
const vec3 = z.tuple([z.number(), z.number(), z.number()]);
const text = z.object({ es: z.string().min(1), en: z.string().min(1) });
export const MATERIALS = [
  'epoxy',
  'tin',
  'copper',
  'gold',
  'silicon',
  'ceramic',
  'ceramicWhite',
  'ferrite',
  'aluminium',
  'sleeve',
  'rubber',
  'resistorBody',
  'bandBrown',
  'bandBlack',
  'bandOrange',
  'bandGold',
  'quartz',
  'lens',
  'nickel',
  'substrate',
  'plastic',
  'solder',
  'paper',
  'polymer',
  'mark',
] as const;
const material = z.enum(MATERIALS);
const repeat = z.object({ count: z.number().int().min(2).max(32), step: vec3 }).nullable();

const shapeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('box'), material, at: vec3, size: vec3, repeat }),
  z.object({
    kind: z.literal('cylinder'),
    material,
    at: vec3,
    r: z.number().positive(),
    /** Top radius (a cone when different from `r`); null = same. */
    r2: z.number().min(0).nullable(),
    h: z.number().positive(),
    axis: z.enum(['x', 'y', 'z']),
    repeat,
  }),
  z.object({ kind: z.literal('sphere'), material, at: vec3, r: z.number().positive(), repeat }),
  z.object({ kind: z.literal('torus'), material, at: vec3, r: z.number().positive(), tube: z.number().positive(), axis: z.enum(['x', 'y', 'z']), repeat }),
]);
export type PartShape = z.infer<typeof shapeSchema>;

const packageSchema = z.object({
  name: text,
  /** Real-world size for the caption, e.g. "6.5 × 6.1 mm". */
  size: z.string(),
  /** Width × height × depth of the whole part (camera framing). */
  bounds: vec3,
  parts: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z][a-z0-9_]*$/),
        name: text,
        about: text,
        /** Inside the body: drawn when the body is see-through or exploded. */
        inner: z.boolean(),
        explode: vec3,
        shapes: z.array(shapeSchema).min(1),
      }),
    )
    .min(1),
  /** Where the part's label is printed (top face centre) and its width. */
  marking: z.object({ at: vec3, width: z.number().positive() }).nullable(),
  /** Pad centres on the board (x, z), for traces. */
  pads: z.array(z.tuple([z.number(), z.number()])).min(1),
});

export const partsCatalogSchema = z
  .object({
    schema: z.literal('parts.v1'),
    materials: z.record(material, z.object({ color: z.string().regex(/^#[0-9a-f]{6}$/), metalness: z.number().min(0).max(1), roughness: z.number().min(0).max(1), opacity: z.number().min(0).max(1) })),
    packages: z.record(z.enum(COMPONENT_PACKAGES), packageSchema),
    /** Package drawn for a symbol when the AI did not name one. */
    bySymbol: z.record(z.enum(COMPONENT_SYMBOLS), z.enum(COMPONENT_PACKAGES)),
    /** Package drawn for a node type when it has neither package nor symbol. */
    byNodeType: z.record(z.enum(NODE_TYPES), z.enum(COMPONENT_PACKAGES)),
  })
  .meta({ title: 'parts.v1' });
export type PartsCatalog = z.infer<typeof partsCatalogSchema>;
type Package = PartsCatalog['packages'][ComponentPackage];
type Part = Package['parts'][number];
type V = [number, number, number];

// ---- builders (keep the data readable) ----
const box = (material: PartShape['material'], at: V, size: V, rep: [number, V] | null = null): PartShape => ({
  kind: 'box',
  material,
  at,
  size,
  repeat: rep ? { count: rep[0], step: rep[1] } : null,
});
const cyl = (material: PartShape['material'], at: V, r: number, h: number, axis: 'x' | 'y' | 'z' = 'y', rep: [number, V] | null = null, r2: number | null = null): PartShape => ({
  kind: 'cylinder',
  material,
  at,
  r,
  r2,
  h,
  axis,
  repeat: rep ? { count: rep[0], step: rep[1] } : null,
});
const ball = (material: PartShape['material'], at: V, r: number, rep: [number, V] | null = null): PartShape => ({
  kind: 'sphere',
  material,
  at,
  r,
  repeat: rep ? { count: rep[0], step: rep[1] } : null,
});
const ring = (material: PartShape['material'], at: V, r: number, tube: number, axis: 'x' | 'y' | 'z', rep: [number, V] | null = null): PartShape => ({
  kind: 'torus',
  material,
  at,
  r,
  tube,
  axis,
  repeat: rep ? { count: rep[0], step: rep[1] } : null,
});
const part = (id: string, es: [string, string], en: [string, string], explode: V, shapes: PartShape[], inner = false): Part => ({
  id,
  name: { es: es[0], en: en[0] },
  about: { es: es[1], en: en[1] },
  inner,
  explode,
  shapes,
});

/** Two-terminal SMD chip (0805: 2.0 × 1.25 mm): body, end caps and what sits inside. */
function chip(name: [string, string], body: PartShape['material'], bodyEs: [string, string], bodyEn: [string, string], inside: Part, size: string): Package {
  const h = 0.6;
  return {
    name: { es: name[0], en: name[1] },
    size,
    bounds: [2, h, 1.25],
    parts: [
      part('body', bodyEs, bodyEn, [0, 1.2, 0], [box(body, [0, h / 2, 0], [1.5, h, 1.25])]),
      inside,
      part(
        'terminals',
        ['Terminales', 'Extremos metalizados (níquel + estaño): se sueldan a los pads de la placa. Una soldadura fría aquí causa fallos intermitentes.'],
        ['Terminals', 'Metallised ends (nickel + tin) soldered to the board pads. A cold joint here causes intermittent faults.'],
        [0, -0.8, 0],
        [box('tin', [-0.86, h / 2, 0], [0.28, h + 0.02, 1.27]), box('tin', [0.86, h / 2, 0], [0.28, h + 0.02, 1.27])],
      ),
    ],
    marking: null,
    pads: [
      [-0.9, 0],
      [0.9, 0],
    ],
  };
}

const LEAD_ABOUT: [[string, string], [string, string]] = [
  ['Patas', 'Conectan el chip con la placa. Se miden aquí: continuidad, diodo, resistencia a masa.'],
  ['Leads', 'Connect the die to the board. This is where you measure: continuity, diode mode, resistance to ground.'],
];
const DIE: [[string, string], [string, string]] = [
  ['Pastilla de silicio (die)', 'El componente real: un trozo de silicio con las uniones P-N. Todo lo demás es encapsulado y conexiones.'],
  ['Silicon die', 'The actual device: a piece of silicon with the P-N junctions. Everything else is package and wiring.'],
];
const WIRES: [[string, string], [string, string]] = [
  ['Hilos de unión', 'Hilos finísimos (oro, cobre o aluminio) que unen la pastilla con las patas. Un pico de corriente puede fundirlos.'],
  ['Bond wires', 'Very thin wires (gold, copper or aluminium) joining the die to the leads. A current spike can fuse them.'],
];
const MOLD: [[string, string], [string, string]] = [
  ['Encapsulado de epoxi', 'Plástico negro que protege la pastilla. Grietas o un abultamiento indican que el componente se sobrecalentó.'],
  ['Epoxy body', 'Black plastic that protects the die. Cracks or a bulge mean the part overheated.'],
];

const packages: Record<ComponentPackage, Package> = {
  TO_220: {
    name: { es: 'TO-220 (pasante)', en: 'TO-220 (through-hole)' },
    size: '10 × 15 × 4.5 mm',
    bounds: [10, 28, 4.5],
    parts: [
      part('body', MOLD[0], MOLD[1], [0, 0, 5], [box('epoxy', [0, 18, 0.5], [10, 9, 4.5])]),
      part(
        'tab',
        ['Aleta metálica', 'Disipa el calor hacia un radiador. Suele estar unida al drenador (o colector): cuidado, tiene tensión.'],
        ['Metal tab', 'Carries heat to a heatsink. It is usually tied to the drain (or collector): careful, it is live.'],
        [0, 0, -5],
        [box('tin', [0, 19.5, -1.9], [10, 13, 1.3])],
      ),
      part('die', DIE[0], DIE[1], [0, 2, 3], [box('silicon', [0, 18, 0.2], [4, 3.5, 0.4])], true),
      part('wires', WIRES[0], WIRES[1], [0, -2, 3], [cyl('gold', [-1.2, 15.5, 0.4], 0.08, 3, 'y'), cyl('gold', [1.2, 15.5, 0.4], 0.08, 3, 'y')], true),
      part('leads', LEAD_ABOUT[0], LEAD_ABOUT[1], [0, -5, 0], [box('tin', [-2.54, 7, 0.5], [0.8, 14, 0.5], [3, [2.54, 0, 0]])]),
    ],
    marking: { at: [0, 18, 2.76], width: 8 },
    pads: [
      [-2.54, 0.5],
      [0, 0.5],
      [2.54, 0.5],
    ],
  },
  TO_252: {
    name: { es: 'DPAK / TO-252 (MOSFET de potencia)', en: 'DPAK / TO-252 (power MOSFET)' },
    size: '6.5 × 6.1 mm',
    bounds: [6.6, 2.4, 9.8],
    parts: [
      part('body', MOLD[0], MOLD[1], [0, 4, 0], [box('epoxy', [0, 1.2, 0], [6.5, 2.3, 6.1])]),
      part(
        'tab',
        ['Pad de drenador', 'Placa metálica bajo el encapsulado soldada a una zona grande de cobre: es el drenador y la salida de calor.'],
        ['Drain pad', 'Metal plate under the body soldered to a large copper area: it is the drain and the heat path.'],
        [0, -2, -2],
        [box('tin', [0, 0.25, -1.1], [5.4, 0.5, 6.4])],
      ),
      part('die', DIE[0], DIE[1], [0, 2.4, 0], [box('silicon', [0, 1.1, -0.3], [3, 0.3, 3])], true),
      part('wires', WIRES[0], WIRES[1], [0, 1.4, 1.2], [cyl('gold', [-1.3, 1.25, 1.8], 0.08, 1.6, 'z'), cyl('gold', [1.3, 1.25, 1.8], 0.08, 1.6, 'z')], true),
      part(
        'leads',
        ['Patas (puerta y fuente)', 'Puerta (G) a la izquierda, fuente (S) a la derecha; el drenador es el pad de abajo. En diodo: fuente→drenador ≈ 0.4–0.6 V.'],
        ['Leads (gate and source)', 'Gate (G) on the left, source (S) on the right; the drain is the bottom pad. Diode mode: source→drain ≈ 0.4–0.6 V.'],
        [0, -1, 3],
        [box('tin', [-2.28, 0.25, 4.2], [0.8, 0.5, 2.6]), box('tin', [2.28, 0.25, 4.2], [0.8, 0.5, 2.6])],
      ),
    ],
    marking: { at: [0, 2.36, 0], width: 5.5 },
    pads: [
      [-2.28, 4.6],
      [2.28, 4.6],
      [0, -1.1],
    ],
  },
  SOT_23: {
    name: { es: 'SOT-23 (transistor pequeño)', en: 'SOT-23 (small transistor)' },
    size: '2.9 × 1.3 mm',
    bounds: [2.9, 1.1, 2.4],
    parts: [
      part('body', MOLD[0], MOLD[1], [0, 1.5, 0], [box('epoxy', [0, 0.6, 0], [2.9, 1, 1.3])]),
      part('die', DIE[0], DIE[1], [0, 0.8, 0], [box('silicon', [0, 0.55, 0], [0.8, 0.2, 0.6])], true),
      part(
        'leads',
        ['Patas', 'Tres patas: en un MOSFET suelen ser puerta, fuente y drenador (el drenador solo en un lado). Mira la hoja de datos: el orden cambia.'],
        ['Leads', 'Three leads: on a MOSFET usually gate, source and drain (drain alone on one side). Check the datasheet: the order varies.'],
        [0, -0.8, 0],
        [box('tin', [-0.95, 0.15, -0.95], [0.4, 0.3, 0.7], [2, [1.9, 0, 0]]), box('tin', [0, 0.15, 0.95], [0.4, 0.3, 0.7])],
      ),
    ],
    marking: { at: [0, 1.11, 0], width: 2.4 },
    pads: [
      [-0.95, -1.1],
      [0.95, -1.1],
      [0, 1.1],
    ],
  },
  SOIC_8: {
    name: { es: 'SOIC-8 (circuito integrado)', en: 'SOIC-8 (integrated circuit)' },
    size: '4.9 × 3.9 mm',
    bounds: [4.9, 1.6, 6],
    parts: [
      part('body', MOLD[0], MOLD[1], [0, 3, 0], [box('epoxy', [0, 0.85, 0], [4.9, 1.5, 3.9]), cyl('mark', [-1.9, 1.61, 1.4], 0.3, 0.02)]),
      part('die', DIE[0], DIE[1], [0, 1.8, 0], [box('silicon', [0, 0.8, 0], [2.2, 0.25, 1.8])], true),
      part('wires', WIRES[0], WIRES[1], [0, 1, 0], [cyl('gold', [-1.9, 0.8, -1.3], 0.05, 0.9, 'z', [4, [1.27, 0, 0]]), cyl('gold', [-1.9, 0.8, 1.3], 0.05, 0.9, 'z', [4, [1.27, 0, 0]])], true),
      part(
        'leads',
        ['Patas (8)', 'La pata 1 está junto al punto. Se cuentan en sentido antihorario mirando desde arriba. Típico en memorias BIOS SPI y controladores.'],
        ['Leads (8)', 'Pin 1 is next to the dot; count anticlockwise from the top. Typical of SPI BIOS chips and controllers.'],
        [0, -1, 0],
        [box('tin', [-1.905, 0.35, -2.6], [0.42, 0.3, 1.1], [4, [1.27, 0, 0]]), box('tin', [-1.905, 0.35, 2.6], [0.42, 0.3, 1.1], [4, [1.27, 0, 0]])],
      ),
    ],
    marking: { at: [0, 1.61, 0], width: 4 },
    pads: [
      [-1.905, 2.7],
      [1.905, 2.7],
      [-1.905, -2.7],
      [1.905, -2.7],
    ],
  },
  QFN: {
    name: { es: 'QFN (chip sin patas)', en: 'QFN (leadless chip)' },
    size: '5 × 5 mm',
    bounds: [5, 0.9, 5],
    parts: [
      part('body', MOLD[0], MOLD[1], [0, 3, 0], [box('epoxy', [0, 0.5, 0], [5, 0.8, 5]), cyl('mark', [-1.9, 0.91, -1.9], 0.25, 0.02)]),
      part('die', DIE[0], DIE[1], [0, 1.8, 0], [box('silicon', [0, 0.45, 0], [2.6, 0.2, 2.6])], true),
      part('wires', WIRES[0], WIRES[1], [0, 1.1, 0], [cyl('gold', [-1.75, 0.45, -0.75], 0.04, 0.9, 'x', [4, [0, 0, 0.5]]), cyl('gold', [1.75, 0.45, -0.75], 0.04, 0.9, 'x', [4, [0, 0, 0.5]])], true),
      part(
        'pads',
        ['Contactos perimetrales', 'No hay patas: los contactos están en el borde inferior. Por eso se resuelda con aire caliente y flux, no con soldador.'],
        ['Edge pads', 'No leads: contacts sit on the bottom edge. That is why it is reworked with hot air and flux, not an iron.'],
        [0, -0.8, 0],
        [
          box('tin', [-1.75, 0.05, -2.35], [0.25, 0.1, 0.5], [8, [0.5, 0, 0]]),
          box('tin', [-1.75, 0.05, 2.35], [0.25, 0.1, 0.5], [8, [0.5, 0, 0]]),
          box('tin', [-2.35, 0.05, -1.75], [0.5, 0.1, 0.25], [8, [0, 0, 0.5]]),
          box('tin', [2.35, 0.05, -1.75], [0.5, 0.1, 0.25], [8, [0, 0, 0.5]]),
        ],
      ),
      part(
        'thermal',
        ['Pad térmico central', 'Pad grande debajo, casi siempre masa (GND). Si no suelda bien, el chip se calienta o pierde la referencia.'],
        ['Thermal pad', 'Large pad underneath, almost always ground. A poor joint makes the chip run hot or lose its reference.'],
        [0, -1.6, 0],
        [box('tin', [0, 0.03, 0], [3.2, 0.06, 3.2])],
      ),
    ],
    marking: { at: [0, 0.91, 0.3], width: 4 },
    pads: [
      [-2.5, 0],
      [2.5, 0],
      [0, -2.5],
      [0, 2.5],
    ],
  },
  BGA: {
    name: { es: 'BGA (bolas de soldadura)', en: 'BGA (ball grid array)' },
    size: '12 × 12 mm',
    bounds: [12, 1.6, 12],
    parts: [
      part(
        'lid',
        ['Pastilla / tapa', 'El silicio (o su tapa metálica) arriba del sustrato. En GPU y chipsets es lo que toca el disipador.'],
        ['Die / lid', 'The silicon (or its metal lid) on top of the substrate. On GPUs and chipsets it is what the heatsink touches.'],
        [0, 3, 0],
        [box('silicon', [0, 1.15, 0], [8, 0.5, 8])],
      ),
      part(
        'substrate',
        ['Sustrato', 'Pequeña placa multicapa que reparte las señales de la pastilla a las bolas. Puede tener condensadores en la cara superior.'],
        ['Substrate', 'Small multilayer board that routes the die signals to the balls. May carry capacitors on top.'],
        [0, 1.2, 0],
        [box('substrate', [0, 0.7, 0], [12, 0.4, 12]), box('ceramic', [-5, 0.95, -5], [1, 0.1, 0.5], [3, [0.8, 0, 0]])],
      ),
      part(
        'balls',
        ['Bolas de soldadura', 'Cientos de bolas bajo el chip. Con el calor y la flexión se agrietan: síntoma clásico de "reballing".'],
        ['Solder balls', 'Hundreds of balls under the chip. Heat cycles and flexing crack them: the classic reballing failure.'],
        [0, -1, 0],
        Array.from({ length: 11 }, (_, i) => ball('solder', [-5, 0.25, -5 + i], 0.25, [11, [1, 0, 0]])),
      ),
    ],
    marking: { at: [0, 1.41, 0], width: 7 },
    pads: [
      [-6, 0],
      [6, 0],
      [0, -6],
      [0, 6],
    ],
  },
  AXIAL: {
    name: { es: 'Resistencia axial (pasante)', en: 'Axial resistor (through-hole)' },
    size: '6.3 × ⌀2.4 mm',
    bounds: [10, 3, 2.6],
    parts: [
      part(
        'body',
        ['Cuerpo cerámico', 'Cilindro de cerámica que sostiene la capa resistiva. Ennegrecido o agrietado = se quemó por exceso de corriente.'],
        ['Ceramic body', 'Ceramic rod that carries the resistive film. Blackened or cracked = burnt by overcurrent.'],
        [0, 3, 0],
        [cyl('resistorBody', [0, 1.6, 0], 1.2, 6.3, 'x')],
      ),
      part(
        'bands',
        ['Bandas de color', 'Indican el valor: marrón-negro-naranja = 10 × 1000 = 10 kΩ; la dorada es la tolerancia (±5 %).'],
        ['Colour bands', 'Give the value: brown-black-orange = 10 × 1000 = 10 kΩ; gold is the tolerance (±5 %).'],
        [0, 4, 0],
        [cyl('bandBrown', [-1.9, 1.6, 0], 1.25, 0.5, 'x'), cyl('bandBlack', [-1, 1.6, 0], 1.25, 0.5, 'x'), cyl('bandOrange', [-0.1, 1.6, 0], 1.25, 0.5, 'x'), cyl('bandGold', [1.9, 1.6, 0], 1.25, 0.5, 'x')],
      ),
      part(
        'film',
        ['Capa resistiva', 'Película de carbón o metal cortada en espiral: la longitud de la espiral fija la resistencia.'],
        ['Resistive film', 'Carbon or metal film cut in a spiral: the spiral length sets the resistance.'],
        [0, 1.5, 3],
        [cyl('copper', [0, 1.6, 0], 1.05, 5.6, 'x')],
        true,
      ),
      part('leads', LEAD_ABOUT[0], LEAD_ABOUT[1], [0, -2, 0], [cyl('tin', [-4.2, 1.6, 0], 0.3, 2.2, 'x'), cyl('tin', [4.2, 1.6, 0], 0.3, 2.2, 'x'), cyl('tin', [-5.1, 0.8, 0], 0.3, 1.6, 'y'), cyl('tin', [5.1, 0.8, 0], 0.3, 1.6, 'y')]),
    ],
    marking: null,
    pads: [
      [-5.1, 0],
      [5.1, 0],
    ],
  },
  RADIAL_CAN: {
    name: { es: 'Condensador electrolítico', en: 'Electrolytic capacitor' },
    size: '⌀8 × 11.5 mm',
    bounds: [8.2, 12, 8.2],
    parts: [
      part(
        'sleeve',
        ['Funda', 'Plástico impreso con capacidad, tensión y la franja del negativo (−). Respeta la polaridad al soldar.'],
        ['Sleeve', 'Printed plastic with capacitance, voltage and the negative (−) stripe. Respect polarity when soldering.'],
        [-8, 0, 0],
        [cyl('sleeve', [0, 6.2, 0], 4.05, 10.6), box('mark', [-4.06, 6.2, 0], [0.05, 10, 1.6])],
      ),
      part(
        'can',
        ['Bote de aluminio', 'Contiene el electrolito. La cruz de arriba es una válvula: si está abombada, el condensador falló.'],
        ['Aluminium can', 'Holds the electrolyte. The cross on top is a vent: if it bulges, the capacitor has failed.'],
        [0, 8, 0],
        [cyl('aluminium', [0, 6.3, 0], 3.95, 10.8), box('tin', [0, 11.71, 0], [6, 0.04, 0.3]), box('tin', [0, 11.71, 0], [0.3, 0.04, 6])],
      ),
      part(
        'roll',
        ['Bobinado de láminas', 'Dos láminas de aluminio separadas por papel con electrolito, enrolladas. La capa de óxido es el dieléctrico.'],
        ['Foil winding', 'Two aluminium foils separated by electrolyte-soaked paper, rolled up. The oxide layer is the dielectric.'],
        [8, 4, 0],
        [cyl('paper', [0, 6, 0], 3.4, 9), ring('aluminium', [0, 10.4, 0], 2.4, 0.15, 'y'), ring('aluminium', [0, 10.4, 0], 1.4, 0.15, 'y')],
        true,
      ),
      part('seal', ['Tapón de goma', 'Sella el bote por abajo. Si gotea electrolito (residuo marrón), hay que cambiarlo.'], ['Rubber seal', 'Seals the can at the bottom. Leaking electrolyte (brown residue) means replace it.'], [0, -3, 0], [cyl('rubber', [0, 0.9, 0], 3.7, 1)]),
      part('leads', LEAD_ABOUT[0], LEAD_ABOUT[1], [0, -5, 0], [cyl('tin', [-1.75, 0.2, 0], 0.3, 1.6), cyl('tin', [1.75, 0.2, 0], 0.3, 1.6)]),
    ],
    marking: null,
    pads: [
      [-1.75, 0],
      [1.75, 0],
    ],
  },
  POLYMER_CAN: {
    name: { es: 'Condensador de polímero sólido', en: 'Solid polymer capacitor' },
    size: '⌀8 × 8 mm',
    bounds: [8.2, 8.5, 8.2],
    parts: [
      part(
        'can',
        ['Bote de aluminio', 'Sin funda y sin válvula: el polímero no hierve ni se seca, por eso dura más cerca del VRM.'],
        ['Aluminium can', 'No sleeve and no vent: the polymer does not boil or dry out, so it lasts longer next to the VRM.'],
        [0, 7, 0],
        [cyl('aluminium', [0, 4.4, 0], 4, 7.6), box('polymer', [-2.6, 8.21, 0], [1.6, 0.04, 5.6])],
      ),
      part(
        'element',
        ['Elemento de polímero', 'Láminas de aluminio con polímero conductor sólido en lugar de electrolito líquido: ESR muy baja.'],
        ['Polymer element', 'Aluminium foils with a solid conductive polymer instead of liquid electrolyte: very low ESR.'],
        [7, 3, 0],
        [cyl('polymer', [0, 4.4, 0], 3.3, 6.2)],
        true,
      ),
      part('seal', ['Base de goma', 'Cierra el bote; las patas salen por ella hacia la placa.'], ['Rubber base', 'Closes the can; the leads go through it to the board.'], [0, -3, 0], [cyl('rubber', [0, 0.4, 0], 3.9, 0.8)]),
      part('leads', LEAD_ABOUT[0], LEAD_ABOUT[1], [0, -5, 0], [cyl('tin', [-1.75, 0.1, 0], 0.3, 1.2), cyl('tin', [1.75, 0.1, 0], 0.3, 1.2)]),
    ],
    marking: null,
    pads: [
      [-1.75, 0],
      [1.75, 0],
    ],
  },
  CHIP_RESISTOR: chip(
    ['Resistencia SMD (0805)', 'SMD resistor (0805)'],
    'epoxy',
    ['Capa protectora', 'Cubierta negra con el código impreso (103 = 10 × 10³ = 10 kΩ).'],
    ['Overcoat', 'Black coating with the printed code (103 = 10 × 10³ = 10 kΩ).'],
    part(
      'film',
      ['Película resistiva', 'Capa de óxido metálico sobre cerámica blanca, recortada con láser hasta el valor exacto.'],
      ['Resistive film', 'Metal-oxide layer on white ceramic, laser-trimmed to the exact value.'],
      [0, 0.6, 0],
      [box('ceramicWhite', [0, 0.2, 0], [1.5, 0.4, 1.2]), box('copper', [0, 0.45, 0], [1.3, 0.06, 1])],
      true,
    ),
    '2.0 × 1.25 mm',
  ),
  CHIP_CAPACITOR: chip(
    ['Condensador cerámico MLCC (0805)', 'MLCC ceramic capacitor (0805)'],
    'ceramic',
    ['Cuerpo cerámico', 'Sin marcas: el valor se mide. Uno en corto pone la línea a masa (se calienta al inyectar tensión).'],
    ['Ceramic body', 'No markings: measure it. A shorted one pulls the rail to ground (it heats when you inject voltage).'],
    part(
      'layers',
      ['Capas de electrodos', 'Decenas de capas de níquel intercaladas con cerámica: cuantas más capas, más capacidad.'],
      ['Electrode layers', 'Dozens of nickel layers interleaved with ceramic: more layers, more capacitance.'],
      [0, 0.8, 0],
      [box('nickel', [-0.1, 0.12, 0], [1.2, 0.03, 1], [6, [0.2, 0.07, 0]])],
      true,
    ),
    '2.0 × 1.25 mm',
  ),
  CHIP_LED: chip(
    ['LED SMD (0805)', 'SMD LED (0805)'],
    'ceramicWhite',
    ['Cuerpo', 'Base blanca con una marca verde o una esquina cortada del lado del cátodo.'],
    ['Body', 'White base with a green mark or cut corner on the cathode side.'],
    part(
      'chip',
      ['Chip emisor y lente', 'Una unión P-N que emite luz en directa (≈ 2 V rojo, ≈ 3 V azul/blanco) bajo una lente de resina.'],
      ['Emitter chip and lens', 'A P-N junction that emits light when forward biased (≈ 2 V red, ≈ 3 V blue/white) under a resin lens.'],
      [0, 0.9, 0],
      [box('silicon', [0, 0.62, 0], [0.3, 0.1, 0.3]), box('lens', [0, 0.7, 0], [1.4, 0.2, 1.15])],
    ),
    '2.0 × 1.25 mm',
  ),
  CHIP_FUSE: chip(
    ['Fusible SMD', 'SMD fuse'],
    'ceramicWhite',
    ['Cuerpo cerámico', 'Suele llevar una letra de código de corriente. Abierto (sin continuidad) = algo aguas abajo consumió de más.'],
    ['Ceramic body', 'Often marked with a current code letter. Open (no continuity) = something downstream drew too much.'],
    part(
      'element',
      ['Elemento fusible', 'Pista metálica fina que se funde cuando pasa más corriente de la nominal, cortando la alimentación.'],
      ['Fuse element', 'Thin metal trace that melts above its rated current, cutting the supply.'],
      [0, 0.8, 0],
      [box('copper', [0, 0.3, 0], [1.4, 0.04, 0.15])],
      true,
    ),
    '2.0 × 1.25 mm',
  ),
  SOD_123: {
    name: { es: 'Diodo SMD (SOD-123)', en: 'SMD diode (SOD-123)' },
    size: '2.7 × 1.6 mm',
    bounds: [3.8, 1.2, 1.6],
    parts: [
      part('body', MOLD[0], MOLD[1], [0, 1.5, 0], [box('epoxy', [0, 0.6, 0], [2.7, 1.1, 1.6])]),
      part(
        'band',
        ['Franja del cátodo', 'Marca el cátodo (K). En modo diodo, rojo en ánodo y negro en cátodo debe leer ≈ 0.2–0.7 V.'],
        ['Cathode band', 'Marks the cathode (K). In diode mode, red on anode and black on cathode should read ≈ 0.2–0.7 V.'],
        [0, 2, 0],
        [box('mark', [-1, 1.16, 0], [0.4, 0.02, 1.6])],
      ),
      part('die', DIE[0], DIE[1], [0, 0.9, 0], [box('silicon', [0, 0.55, 0], [0.6, 0.2, 0.6])], true),
      part('leads', LEAD_ABOUT[0], LEAD_ABOUT[1], [0, -0.8, 0], [box('tin', [-1.6, 0.1, 0], [0.7, 0.2, 0.6]), box('tin', [1.6, 0.1, 0], [0.7, 0.2, 0.6])]),
    ],
    marking: null,
    pads: [
      [-1.7, 0],
      [1.7, 0],
    ],
  },
  POWER_INDUCTOR: {
    name: { es: 'Bobina de potencia blindada', en: 'Shielded power inductor' },
    size: '7 × 7 × 3 mm',
    bounds: [7, 3, 7],
    parts: [
      part(
        'shield',
        ['Núcleo moldeado', 'Polvo de ferrita/aleación que encierra la bobina y concentra el campo magnético (menos interferencia).'],
        ['Moulded core', 'Ferrite/alloy powder around the coil that concentrates the magnetic field (less interference).'],
        [0, 5, 0],
        [box('ferrite', [0, 1.5, 0], [7, 3, 7])],
      ),
      part(
        'coil',
        ['Bobinado de cobre', 'Hilo de cobre esmaltado. Mide casi 0 Ω: en un VRM, si mide abierto, la fase no entrega corriente.'],
        ['Copper winding', 'Enamelled copper wire. It measures almost 0 Ω: on a VRM, if it reads open, the phase delivers no current.'],
        [0, 2.4, 0],
        [ring('copper', [0, 1.1, 0], 2.2, 0.45, 'y'), ring('copper', [0, 1.9, 0], 2.2, 0.45, 'y')],
        true,
      ),
      part(
        'terminals',
        ['Terminales', 'Dos terminales anchos: uno a la salida de los MOSFET (fase), otro a la línea de salida (VCORE).'],
        ['Terminals', 'Two wide terminals: one to the MOSFET switch node (phase), the other to the output rail (VCORE).'],
        [0, -1.2, 0],
        [box('tin', [-2.8, 0.1, 0], [1.4, 0.2, 3]), box('tin', [2.8, 0.1, 0], [1.4, 0.2, 3])],
      ),
    ],
    marking: { at: [0, 3.01, 0], width: 5 },
    pads: [
      [-2.8, 0],
      [2.8, 0],
    ],
  },
  TOROID: {
    name: { es: 'Bobina toroidal', en: 'Toroidal inductor' },
    size: '⌀12 mm',
    bounds: [13, 14, 6],
    parts: [
      part(
        'core',
        ['Núcleo toroidal', 'Anillo de ferrita o hierro en polvo: el campo queda dentro del anillo. Una grieta cambia la inductancia.'],
        ['Toroidal core', 'Ferrite or iron-powder ring: the field stays inside the ring. A crack changes the inductance.'],
        [0, 6, 0],
        [ring('ferrite', [0, 7, 0], 4.5, 1.8, 'z')],
      ),
      part(
        'winding',
        ['Espiras de cobre', 'Vueltas de hilo alrededor del anillo: más vueltas, más inductancia. En un transformador hay dos devanados.'],
        ['Copper turns', 'Turns of wire around the ring: more turns, more inductance. A transformer has two windings.'],
        [0, 2, 4],
        [ring('copper', [-3.2, 7, 0], 2.1, 0.3, 'y', [7, [1.07, 0, 0]])],
      ),
      part('leads', LEAD_ABOUT[0], LEAD_ABOUT[1], [0, -3, 0], [cyl('copper', [-2.5, 1.2, 0], 0.4, 2.4), cyl('copper', [2.5, 1.2, 0], 0.4, 2.4)]),
    ],
    marking: null,
    pads: [
      [-2.5, 0],
      [2.5, 0],
    ],
  },
  CRYSTAL_HC49: {
    name: { es: 'Cristal de cuarzo HC-49', en: 'HC-49 quartz crystal' },
    size: '11 × 4.7 mm',
    bounds: [11, 4, 4.7],
    parts: [
      part(
        'can',
        ['Cápsula metálica', 'Protege el cuarzo. La frecuencia va impresa (p. ej. 32.768 kHz para el RTC, 25 MHz para el chipset).'],
        ['Metal can', 'Protects the quartz. The frequency is printed on it (e.g. 32.768 kHz for the RTC, 25 MHz for the chipset).'],
        [0, 6, 0],
        [box('tin', [0, 2.1, 0], [10, 3.4, 4.3]), cyl('tin', [-5, 2.1, 0], 1.7, 4.3, 'z'), cyl('tin', [5, 2.1, 0], 1.7, 4.3, 'z')],
      ),
      part(
        'blank',
        ['Lámina de cuarzo', 'Lámina que vibra a una frecuencia exacta (efecto piezoeléctrico). Un golpe la rompe y el reloj no arranca.'],
        ['Quartz blank', 'Plate that vibrates at an exact frequency (piezoelectric effect). A drop breaks it and the clock will not start.'],
        [0, 3, 3],
        [box('quartz', [0, 2.1, 0], [7, 2.4, 0.2]), box('tin', [0, 2.1, 0.12], [4, 1.6, 0.04])],
        true,
      ),
      part('base', ['Base', 'Sella la cápsula; las patas atraviesan el vidrio.'], ['Base', 'Seals the can; the leads pass through glass.'], [0, -1, 0], [box('tin', [0, 0.2, 0], [11, 0.4, 4.7])]),
      part('leads', LEAD_ABOUT[0], LEAD_ABOUT[1], [0, -3, 0], [cyl('tin', [-2.44, 0, 0], 0.25, 1), cyl('tin', [2.44, 0, 0], 0.25, 1)]),
    ],
    marking: { at: [0, 3.81, 0], width: 8 },
    pads: [
      [-2.44, 0],
      [2.44, 0],
    ],
  },
  CRYSTAL_SMD: {
    name: { es: 'Cristal SMD (3225)', en: 'SMD crystal (3225)' },
    size: '3.2 × 2.5 mm',
    bounds: [3.2, 0.8, 2.5],
    parts: [
      part(
        'lid',
        ['Tapa metálica', 'Cierre hermético soldado sobre la base cerámica. Lleva la frecuencia grabada.'],
        ['Metal lid', 'Hermetic lid welded onto the ceramic base. The frequency is engraved on it.'],
        [0, 2, 0],
        [box('tin', [0, 0.65, 0], [3, 0.2, 2.3])],
      ),
      part(
        'blank',
        ['Lámina de cuarzo', 'Vibra a la frecuencia exacta. Con el osciloscopio se ve una senoide en sus patas cuando el circuito funciona.'],
        ['Quartz blank', 'Vibrates at the exact frequency. With a scope you see a sine wave on its pins when the circuit runs.'],
        [0, 1.2, 0],
        [box('quartz', [0, 0.45, 0], [2.2, 0.08, 1.4])],
        true,
      ),
      part('base', ['Base cerámica', 'Cuerpo cerámico con cuatro contactos debajo (dos del cristal, dos de masa).'], ['Ceramic base', 'Ceramic body with four contacts underneath (two for the crystal, two to ground).'], [0, 0, 0], [box('ceramic', [0, 0.25, 0], [3.2, 0.5, 2.5])]),
      part('pads', ['Contactos', 'Cuatro pads en las esquinas.'], ['Pads', 'Four corner pads.'], [0, -0.8, 0], [box('gold', [-1.1, 0.02, -0.8], [0.8, 0.04, 0.6], [2, [2.2, 0, 0]]), box('gold', [-1.1, 0.02, 0.8], [0.8, 0.04, 0.6], [2, [2.2, 0, 0]])]),
    ],
    marking: { at: [0, 0.76, 0], width: 2.6 },
    pads: [
      [-1.1, 0.8],
      [1.1, -0.8],
    ],
  },
  HEADER: {
    name: { es: 'Conector de pines', en: 'Pin header' },
    size: '10.2 × 2.5 mm',
    bounds: [10.2, 9, 2.6],
    parts: [
      part(
        'housing',
        ['Cuerpo plástico', 'Aísla y mantiene los pines a 2.54 mm. En placas: cabezales de ventiladores, panel frontal, depuración.'],
        ['Plastic housing', 'Insulates and holds the pins at 2.54 mm. On boards: fan headers, front panel, debug ports.'],
        [0, -2, 0],
        [box('plastic', [0, 1.25, 0], [10.16, 2.5, 2.5])],
      ),
      part(
        'pins',
        ['Pines', 'Contactos dorados. Se mide en cada pin: alimentación, masa y señal según el esquema.'],
        ['Pins', 'Gold-plated contacts. Measure each pin: power, ground and signal as the schematic says.'],
        [0, 4, 0],
        [box('gold', [-3.81, 4, 0], [0.64, 8.5, 0.64], [4, [2.54, 0, 0]])],
      ),
    ],
    marking: null,
    pads: [
      [-3.81, 0],
      [-1.27, 0],
      [1.27, 0],
      [3.81, 0],
    ],
  },
  TEST_POINT: {
    name: { es: 'Punto de prueba', en: 'Test point' },
    size: '⌀1.5 mm',
    bounds: [2, 0.4, 2],
    parts: [
      part(
        'pad',
        ['Punto de medición', 'Pad de cobre estañado unido a la línea o señal. Aquí apoyas la punta del multímetro u osciloscopio.'],
        ['Measuring point', 'Tinned copper pad tied to the rail or signal. This is where you rest the multimeter or scope probe.'],
        [0, 1, 0],
        [cyl('solder', [0, 0.12, 0], 0.75, 0.24, 'y', null, 0.5), ring('copper', [0, 0.02, 0], 0.85, 0.08, 'y')],
      ),
    ],
    marking: null,
    pads: [[0, 0]],
  },
  MODULE: {
    name: { es: 'Bloque / etapa', en: 'Block / stage' },
    size: '12 × 12 mm',
    bounds: [12, 2.2, 12],
    parts: [
      part(
        'shield',
        ['Blindaje', 'Tapa metálica sobre un bloque de circuito (RF, audio, etapa). Se retira para ver los componentes de dentro.'],
        ['Shield can', 'Metal cover over a circuit block (RF, audio, stage). Remove it to see the parts inside.'],
        [0, 5, 0],
        [box('tin', [0, 1.8, 0], [12, 0.2, 12]), box('tin', [0, 0.9, -5.95], [12, 1.8, 0.1]), box('tin', [0, 0.9, 5.95], [12, 1.8, 0.1]), box('tin', [-5.95, 0.9, 0], [0.1, 1.8, 12]), box('tin', [5.95, 0.9, 0], [0.1, 1.8, 12])],
      ),
      part(
        'inside',
        ['Componentes internos', 'El bloque se estudia como una unidad: entrada, salida y alimentación. Sus piezas aparecen en otros diagramas.'],
        ['Inner parts', 'The block is studied as one unit: input, output and supply. Its parts show up in other diagrams.'],
        [0, 2, 0],
        [box('epoxy', [-2, 0.4, -1], [4, 0.8, 4]), box('ceramic', [3, 0.3, 2], [1.5, 0.6, 0.8], [3, [0, 0, -1.6]]), box('epoxy', [-2.5, 0.5, 3.5], [2.9, 1, 1.3])],
        true,
      ),
    ],
    marking: { at: [0, 1.91, 0], width: 10 },
    pads: [
      [-6, 0],
      [6, 0],
      [0, -6],
      [0, 6],
    ],
  },
};

const bySymbol: Record<ComponentSymbol, ComponentPackage> = {
  MOSFET_N: 'TO_252',
  MOSFET_P: 'SOT_23',
  BJT_NPN: 'SOT_23',
  BJT_PNP: 'SOT_23',
  DIODE: 'SOD_123',
  ZENER: 'SOD_123',
  SCHOTTKY: 'SOD_123',
  LED: 'CHIP_LED',
  RESISTOR: 'CHIP_RESISTOR',
  CAPACITOR: 'CHIP_CAPACITOR',
  CAPACITOR_POLARIZED: 'POLYMER_CAN',
  INDUCTOR: 'POWER_INDUCTOR',
  TRANSFORMER: 'TOROID',
  FUSE: 'CHIP_FUSE',
  CRYSTAL: 'CRYSTAL_SMD',
  IC: 'QFN',
  CONNECTOR: 'HEADER',
  OTHER: 'MODULE',
};

export const PARTS_CATALOG: PartsCatalog = {
  schema: 'parts.v1',
  materials: {
    epoxy: { color: '#1d1f22', metalness: 0, roughness: 0.55, opacity: 1 },
    tin: { color: '#c9ccd1', metalness: 0.9, roughness: 0.3, opacity: 1 },
    copper: { color: '#c46a32', metalness: 0.85, roughness: 0.35, opacity: 1 },
    gold: { color: '#d8a93b', metalness: 1, roughness: 0.25, opacity: 1 },
    silicon: { color: '#3b4357', metalness: 0.6, roughness: 0.2, opacity: 1 },
    ceramic: { color: '#b8946a', metalness: 0, roughness: 0.7, opacity: 1 },
    ceramicWhite: { color: '#ecebe6', metalness: 0, roughness: 0.6, opacity: 1 },
    ferrite: { color: '#3a3a3c', metalness: 0.3, roughness: 0.8, opacity: 1 },
    aluminium: { color: '#b9bec4', metalness: 0.95, roughness: 0.35, opacity: 1 },
    sleeve: { color: '#1f4e8c', metalness: 0.1, roughness: 0.4, opacity: 1 },
    rubber: { color: '#2a2a2a', metalness: 0, roughness: 0.9, opacity: 1 },
    resistorBody: { color: '#d9c49b', metalness: 0, roughness: 0.6, opacity: 1 },
    bandBrown: { color: '#6b3d1e', metalness: 0, roughness: 0.6, opacity: 1 },
    bandBlack: { color: '#151515', metalness: 0, roughness: 0.6, opacity: 1 },
    bandOrange: { color: '#e07b1f', metalness: 0, roughness: 0.6, opacity: 1 },
    bandGold: { color: '#c9a23a', metalness: 0.8, roughness: 0.3, opacity: 1 },
    quartz: { color: '#dfe9ee', metalness: 0.1, roughness: 0.1, opacity: 0.75 },
    lens: { color: '#f4e7a1', metalness: 0, roughness: 0.1, opacity: 0.6 },
    nickel: { color: '#9ea3a8', metalness: 0.9, roughness: 0.35, opacity: 1 },
    substrate: { color: '#3d5a3c', metalness: 0.1, roughness: 0.6, opacity: 1 },
    plastic: { color: '#202124', metalness: 0, roughness: 0.6, opacity: 1 },
    solder: { color: '#d5d8dc', metalness: 0.9, roughness: 0.2, opacity: 1 },
    paper: { color: '#cdbb94', metalness: 0, roughness: 0.9, opacity: 1 },
    polymer: { color: '#6a3f8f', metalness: 0.2, roughness: 0.5, opacity: 1 },
    mark: { color: '#d7dadf', metalness: 0, roughness: 0.6, opacity: 1 },
  },
  packages,
  bySymbol,
  byNodeType: { RAIL: 'TEST_POINT', SIGNAL: 'TEST_POINT', IC: 'QFN', COMPONENT: 'CHIP_RESISTOR', CONNECTOR: 'HEADER', STAGE: 'MODULE', BLOCK: 'MODULE' },
};

/** Package to draw: the one the AI named, else the symbol's default, else the node type's. */
export function packageFor(p: { readonly package?: ComponentPackage | null; readonly symbol?: ComponentSymbol | null; readonly type: (typeof NODE_TYPES)[number] }): ComponentPackage {
  return p.package ?? (p.symbol ? bySymbol[p.symbol] : PARTS_CATALOG.byNodeType[p.type]);
}
