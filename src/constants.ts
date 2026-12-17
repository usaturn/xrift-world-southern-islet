export const WORLD_CONFIG = {
  /** World name shown in XRift. */
  title: 'AI Slop 南の小島 DeepSeek-V4.1-Flash-1214',
  description:
    '白い砂浜と透き通った海、ヤシの木と潮騒が広がる小さな南国の島。寄せては返す波と、風に揺れる葉や砂浜の生き物たちがゆっくりと時間を進めます。 GitHub: https://github.com/usaturn/xrift-world-southern-islet',
  /** Half-size of the terrain mesh in metres. */
  terrainExtent: 72,
  terrainSegments: 120,
  oceanRadius: 1600,
  skyRadius: 2000,
} as const

/** Direction from the island towards the afternoon sun (south-west, elevation ~46°). */
export const SUN_DIRECTION = [-0.569, 0.719, 0.399] as const

export const COLORS = {
  skyZenith: '#1250a8',
  skyMid: '#3380d0',
  skyHorizon: '#c7e4f1',
  sunTint: '#fff3da',
  fog: '#b9dceb',

  deepSea: '#0a3c72',
  midSea: '#0d6a9c',
  lagoonSea: '#1aa0b2',
  shallowSea: '#46cfc2',
  veryShallowSea: '#8fe3da',
  foam: '#f2faf8',
  foamShade: '#d3e6ec',

  sandDry: '#e6d3ac',
  sandWarm: '#d2bd92',
  sandHalfDry: '#6d5d46',
  sandWet: '#2c2620',
  sandDeepWet: '#191512',
  sandUnderwater: '#d8c8a0',

  palmTrunk: '#8a7a62',
  palmTrunkDark: '#5e5344',
  palmLichen: '#9a9a82',
  frondGreen: '#47712b',
  frondGreenLight: '#6e9238',
  frondGreenShade: '#26481f',
  frondDry: '#8b6b3a',
  frondDryLight: '#a79a52',

  rockDark: '#4b4844',
  rockLight: '#7a6f60',
  rockWet: '#262523',
  rockMoss: '#3c4a32',

  woodLight: '#b7ad9c',
  woodDark: '#6e6252',
  woodSplit: '#9a7b56',

  shellCream: '#e9ddc8',
  shellPink: '#dda48c',
  shellPeach: '#e79b86',
  shellBrown: '#7c5135',
  shellOrange: '#d77a33',
  starfish: '#d65a34',
  urchin: '#3a2e3a',

  crabSand: '#d3b98d',
  crabRed: '#b94a2e',
  crabClaw: '#d9622e',
  crabCream: '#e4d3ae',

  glassGreen: '#2e6b4b',
  glassAmber: '#7a4a1e',
  glassAqua: '#5ba8a0',
  glassClear: '#bfdcd6',
  cork: '#b38c5d',
  paper: '#eadcbd',

  gullWhite: '#f7f6f2',
  gullGray: '#aeb6bd',
  gullBlack: '#30343a',
  gullBeak: '#e8b33a',
} as const
