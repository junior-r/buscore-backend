/** Schematic symbols the clients can draw (no images from the internet). */
export const COMPONENT_SYMBOLS = [
  'MOSFET_N',
  'MOSFET_P',
  'BJT_NPN',
  'BJT_PNP',
  'DIODE',
  'ZENER',
  'SCHOTTKY',
  'LED',
  'RESISTOR',
  'CAPACITOR',
  'CAPACITOR_POLARIZED',
  'INDUCTOR',
  'TRANSFORMER',
  'FUSE',
  'CRYSTAL',
  'IC',
  'CONNECTOR',
  'OTHER',
] as const;
export type ComponentSymbol = (typeof COMPONENT_SYMBOLS)[number];

/**
 * Physical packages the clients can build in 3D (recipes in `parts-catalog.ts`, served as
 * `contracts/visual/parts.v1.json`). What a part looks like on a real board.
 */
export const COMPONENT_PACKAGES = [
  'TO_220',
  'TO_252',
  'SOT_23',
  'SOIC_8',
  'QFN',
  'BGA',
  'AXIAL',
  'RADIAL_CAN',
  'POLYMER_CAN',
  'CHIP_RESISTOR',
  'CHIP_CAPACITOR',
  'CHIP_LED',
  'CHIP_FUSE',
  'SOD_123',
  'POWER_INDUCTOR',
  'TOROID',
  'CRYSTAL_HC49',
  'CRYSTAL_SMD',
  'HEADER',
  'TEST_POINT',
  'MODULE',
] as const;
export type ComponentPackage = (typeof COMPONENT_PACKAGES)[number];
