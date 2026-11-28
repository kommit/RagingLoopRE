import { splitCrLfLines } from './scenarioParser.js';

export interface ResourceRegistryData {
  backgrounds: Map<number, string>;
  characters: Map<number, string>;
  spriteStudios: Map<number, string>;
  items: Map<number, string[]>;
  brows: Map<number, string[]>;
  eyes: Map<number, string[]>;
  mouths: Map<number, string[]>;
  colors: Map<number, string[]>;
}

type SectionName =
  | 'BACKGROUND'
  | 'CHARACTER'
  | 'SPRITESTUDIO'
  | 'ITEM'
  | 'BROW'
  | 'EYE'
  | 'MOUTH'
  | 'COLOR';

const SECTIONS: readonly SectionName[] = [
  'BACKGROUND',
  'CHARACTER',
  'SPRITESTUDIO',
  'ITEM',
  'BROW',
  'EYE',
  'MOUTH',
  'COLOR',
];

/**
 * 1:1 port of `ViewController.ImageLoad()` (`resourcedef`).
 */
export function parseResourceDef(rawContent: string): ResourceRegistryData {
  const data: ResourceRegistryData = {
    backgrounds: new Map(),
    characters: new Map(),
    spriteStudios: new Map(),
    items: new Map(),
    brows: new Map(),
    eyes: new Map(),
    mouths: new Map(),
    colors: new Map(),
  };

  let currentSection: SectionName = 'BACKGROUND';
  const lines = splitCrLfLines(rawContent);

  for (const line of lines) {
    if (line.length === 0 || line.startsWith('#') || line.startsWith('//')) {
      continue;
    }

    if (line.startsWith('@@')) {
      const matched = SECTIONS.find((sec) => line.includes(sec));
      if (!matched) {
        throw new Error(`Unknown @@ section in resourcedef: ${line}`);
      }
      currentSection = matched;
      continue;
    }

    const parts = line.split(',');
    const idTokens = parts[0].split('|');
    if (parts.length <= 1) {
      // e.g. `18` with no expressions/items defined
      continue;
    }

    const tail = parts.slice(1);
    for (const idToken of idTokens) {
      const key = Number.parseInt(idToken.trim(), 10);
      if (Number.isNaN(key)) {
        throw new Error(`Invalid integer ID "${idToken}" in resourcedef line: ${line}`);
      }
      switch (currentSection) {
        case 'BACKGROUND':
          data.backgrounds.set(key, tail[0]);
          break;
        case 'CHARACTER':
          data.characters.set(key, tail[0]);
          break;
        case 'SPRITESTUDIO':
          data.spriteStudios.set(key, tail[0]);
          break;
        case 'ITEM':
          data.items.set(key, [...tail]);
          break;
        case 'BROW':
          data.brows.set(key, [...tail]);
          break;
        case 'EYE':
          data.eyes.set(key, [...tail]);
          break;
        case 'MOUTH':
          data.mouths.set(key, [...tail]);
          break;
        case 'COLOR':
          data.colors.set(key, [...tail]);
          break;
      }
    }
  }

  return data;
}
