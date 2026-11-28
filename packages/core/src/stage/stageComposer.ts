import type { ResourceRegistryData } from '../parser/index.js';
import {
  MESSAGE_BASE_COLORS_RGB,
  SPEAKER_COLORS_RGB,
  VIRTUAL_HEIGHT,
  VIRTUAL_WIDTH,
  WIPE_COLORS_RGB,
  type BustSlotState,
  type GameLanguage,
  type StageSnapshot,
} from '../state/index.js';

export const PRIORITY_BG = 10;
export const PRIORITY_MESSAGE_BOX = 490;
export const PRIORITY_SLOT_9 = 499; // `-(buttonMenu.Z) - 21 = 520 - 21 = 499` (`MainScene.cs` line 1715)
export const PRIORITY_MENU_BUTTONS = 520;
export const PRIORITY_MESSAGE_TEXT = 530;

export type CharacterLayerRole = 'body' | 'brow' | 'eye' | 'mouth' | 'color' | 'item';

export interface ComposedCharacterLayer {
  role: CharacterLayerRole;
  /** StreamingAssets relative path without extension (e.g. `01/body_01`, `01/1_eye`) */
  assetPath: string;
  /** Optional closed-eye frame path when `shutEye >= 0` on `eye` layer */
  shutEyeAssetPath?: string;
  /** Deterministic 6-phase 30fps blink cycle matching `MainScene.ImgFace` lines 1885-1889 */
  blinkTimingFrames?: readonly [number, number, number, number, number, number];
  /** Relative Z order inside the bust container (higher = closer to camera) */
  localZOrder: number;
  itemSlot?: number;
}

export interface ComposedBustNode {
  nodeType: 'bust';
  slot: number;
  charId: number;
  /** Top-left screen X in 1280x720 virtual coordinates (Pivot = (0, 0)) */
  x: number;
  /** Top-left screen Y in 1280x720 virtual coordinates (Pivot = (0, 0)) */
  y: number;
  yAuto: boolean;
  /** Uniform scale factor (`1.0` = 100%, `0.83` = 83%) anchored at top-left `(x, y)` */
  scale: number;
  /** Opacity `0.0` .. `1.0` */
  alpha: number;
  rotation: number;
  zPriority: number;
  rendersAboveMessageBox: boolean;
  layers: ComposedCharacterLayer[];
  anim: BustSlotState['anim'];
  transition: BustSlotState['transition'];
}

export type SpriteStudioEffectKind = 'date_transition' | 'mist_overlay' | 'key_effect' | 'unknown';

export interface SpriteStudioDescriptor {
  ssId: number;
  prefabPath: string;
  effectKind: SpriteStudioEffectKind;
  /** e.g. `'0510'`..`'0520'`, `'other'`, `'day'`, `'evening'`, `'night'`, `'key_ring'`, `'key_burst'` */
  variant: string;
  /** Corresponding static fallback/companion UI graphic where applicable */
  fallbackUiImage?: string;
}

export interface ComposedSpriteStudioNode {
  nodeType: 'spritestudio';
  slot: number;
  zPriority: number;
  rendersAboveMessageBox: boolean;
  descriptor: SpriteStudioDescriptor;
}

export type ComposedStageSlotNode = ComposedBustNode | ComposedSpriteStudioNode;

export interface SceneGraphSnapshot {
  virtualWidth: number;
  virtualHeight: number;
  language: GameLanguage;
  bgColorRgb: [number, number, number];
  bgColorHex: string;
  background: {
    resourceId: number;
    assetPath: string;
    zPriority: number;
  } | null;
  /** Sorted ascending by `zPriority` (back-to-front painter's order) */
  slotNodes: ComposedStageSlotNode[];
  wipeOverlay: {
    active: boolean;
    state: 'clear' | 'out' | 'in';
    colorRgb: readonly [number, number, number];
    alpha: number;
    durationFrames: number;
  };
  screenQuake: {
    active: boolean;
    continuousIntensity: number;
    amplitudePx: number;
  };
  messageLayer: {
    visible: boolean;
    windowStyle: number;
    messageType: number;
    secretBox: boolean;
    boxTexture: 'x00' | 'x00_back';
    nameTexture: 'x07' | 'x07_back';
    baseColorRgb: readonly [number, number, number];
    speakerColorRgb: readonly [number, number, number];
    zPriorityBox: number;
    zPriorityText: number;
  };
}

export function rgbToHex([r, g, b]: readonly [number, number, number]): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${[clamp(r), clamp(g), clamp(b)].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

export function computeSlotPriority(slot: number, zOrderOverride: number | null = null): number {
  if (zOrderOverride !== null) {
    return zOrderOverride;
  }
  if (slot === 9) {
    return PRIORITY_SLOT_9;
  }
  return 20 + slot * 20;
}

/**
 * Resolves any `@@SPRITESTUDIO` entry (`365..379`, `396..397`) into a structured visual descriptor.
 */
export function describeSpriteStudioAsset(ssId: number, prefabPath: string): SpriteStudioDescriptor {
  const dateMatch = /day_move_(\d{4}|other)_Control$/i.exec(prefabPath);
  if (dateMatch) {
    const variant = dateMatch[1];
    // Map 0510 -> data_-2, 0511 -> data_-1, 0512 -> data_0, ..., 0520 -> data_8, other -> data_other
    let fallbackUiImage = 'ui/data_other';
    if (variant !== 'other') {
      const dayNum = Number.parseInt(variant.slice(2), 10);
      const offset = dayNum - 12;
      fallbackUiImage = `ui/data_${offset}`;
    }
    return {
      ssId,
      prefabPath,
      effectKind: 'date_transition',
      variant,
      fallbackUiImage,
    };
  }

  if (prefabPath.includes('fog_hiru')) {
    return { ssId, prefabPath, effectKind: 'mist_overlay', variant: 'day' };
  }
  if (prefabPath.includes('fog_yuu')) {
    return { ssId, prefabPath, effectKind: 'mist_overlay', variant: 'evening' };
  }
  if (prefabPath.includes('fog_yoru')) {
    return { ssId, prefabPath, effectKind: 'mist_overlay', variant: 'night' };
  }
  if (prefabPath.includes('key_move01')) {
    return { ssId, prefabPath, effectKind: 'key_effect', variant: 'key_ring' };
  }
  if (prefabPath.includes('key_move02')) {
    return { ssId, prefabPath, effectKind: 'key_effect', variant: 'key_burst' };
  }

  return { ssId, prefabPath, effectKind: 'unknown', variant: prefabPath };
}

/**
 * Exact replica of `Game.NewSprite` + `GameExtention.ScaleTo` + `MainScene.ImgFace` / `ImgItem`
 * Unity world-space center calculation, used to cross-verify our top-left `(0, 0)` pivot screen formula.
 *
 * Unity camera is orthographic covering `[-640, +640] x [-360, +360]` (Y-up).
 */
export function computeOriginalUnityWorldBounds(params: {
  slotX: number;
  slotY: number;
  bodyWidthPx: number;
  bodyHeightPx: number;
  scalePercent: number;
  partWidthPx: number;
  partHeightPx: number;
}): {
  unityCenterX: number;
  unityCenterY: number;
  screenTopLeftX: number;
  screenTopLeftY: number;
  scaledWidthPx: number;
  scaledHeightPx: number;
} {
  const { slotX, slotY, bodyWidthPx, bodyHeightPx, scalePercent, partWidthPx, partHeightPx } = params;

  // 1. `Game.NewSprite(slotX, slotY, body)` at initial scale 100 (`pixelsPerUnit = 100`)
  let bodyCenterX = slotX - VIRTUAL_WIDTH / 2 + bodyWidthPx / 2;
  let bodyCenterY = -slotY + VIRTUAL_HEIGHT / 2 - bodyHeightPx / 2;

  // 2. `BODY.ScaleTo(new Vector3(scalePercent, scalePercent, 1f))` (`GameExtention.cs` lines 58-68)
  const scale = scalePercent / 100;
  const scaledBodyW = bodyWidthPx * scale;
  const scaledBodyH = bodyHeightPx * scale;
  bodyCenterX += (scaledBodyW - bodyWidthPx) / 2;
  bodyCenterY += -(scaledBodyH - bodyHeightPx) / 2;

  // 3. `MainScene.ImgFace` / `ImgItem` (`s.localScale = 1` under `BODY` -> world size is `partPx * scale`)
  const scaledPartW = partWidthPx * scale;
  const scaledPartH = partHeightPx * scale;
  const partCenterX = bodyCenterX - (scaledBodyW - scaledPartW) / 2;
  const partCenterY = bodyCenterY + (scaledBodyH - scaledPartH) / 2;

  // 4. Convert Unity world center + size back to 1280x720 top-left screen coordinates:
  //    leftWorld = partCenterX - scaledPartW / 2; screenX = leftWorld + 640
  //    topWorld  = partCenterY + scaledPartH / 2; screenY = 360 - topWorld
  const screenTopLeftX = partCenterX - scaledPartW / 2 + VIRTUAL_WIDTH / 2;
  const screenTopLeftY = VIRTUAL_HEIGHT / 2 - (partCenterY + scaledPartH / 2);

  return {
    unityCenterX: partCenterX,
    unityCenterY: partCenterY,
    screenTopLeftX,
    screenTopLeftY,
    scaledWidthPx: scaledPartW,
    scaledHeightPx: scaledPartH,
  };
}

/**
 * Candidate StreamingAssets URL paths in resolution priority order matching `Game.LoadStreamImage()`.
 */
export function getStreamingImageCandidates(assetPath: string, language: GameLanguage): string[] {
  const normalized = assetPath.includes('/') ? assetPath : `ui/${assetPath}`;
  if (language === 'en') {
    return [
      `EN/${normalized}.png`,
      `EN/${normalized}.jpg`,
      `${normalized}.png`,
      `${normalized}.jpg`,
    ];
  }
  return [`${normalized}.png`, `${normalized}.jpg`];
}

/**
 * Compose a `StageSnapshot` + `ResourceRegistryData` into a deterministic `SceneGraphSnapshot`.
 */
export function composeSceneGraph(
  stage: StageSnapshot,
  registry: ResourceRegistryData,
  language: GameLanguage = 'ja',
): SceneGraphSnapshot {
  const bgPath =
    stage.bgResourceId !== null ? (registry.backgrounds.get(stage.bgResourceId) ?? null) : null;

  const slotNodes: ComposedStageSlotNode[] = [];

  for (const slotState of stage.slots) {
    if (!slotState.active || slotState.kind === 'none') continue;
    const zPriority = computeSlotPriority(slotState.slot, slotState.zOrderOverride);
    const rendersAboveMessageBox = zPriority > PRIORITY_MESSAGE_BOX;

    if (slotState.kind === 'spritestudio' && slotState.spriteStudioId !== null) {
      const prefabPath = registry.spriteStudios.get(slotState.spriteStudioId) ?? `ss/unknown_${slotState.spriteStudioId}`;
      slotNodes.push({
        nodeType: 'spritestudio',
        slot: slotState.slot,
        zPriority,
        rendersAboveMessageBox,
        descriptor: describeSpriteStudioAsset(slotState.spriteStudioId, prefabPath),
      });
      continue;
    }

    if (slotState.kind === 'bust' && slotState.charId !== null) {
      const charId = slotState.charId;
      const layers: ComposedCharacterLayer[] = [];

      const bodyPath = registry.characters.get(charId);
      if (bodyPath) {
        layers.push({
          role: 'body',
          assetPath: bodyPath,
          localZOrder: 0,
        });
      }

      if (slotState.face) {
        const { brow, eye, mouth, faceColor, shutEye } = slotState.face;
        let faceOrder = 1;

        const browList = registry.brows.get(charId);
        if (browList && brow >= 0 && brow < browList.length && browList[brow]) {
          layers.push({
            role: 'brow',
            assetPath: browList[brow],
            localZOrder: faceOrder++,
          });
        }

        const eyeList = registry.eyes.get(charId);
        if (eyeList && eye >= 0 && eye < eyeList.length && eyeList[eye]) {
          const shutPath =
            shutEye >= 0 && shutEye < eyeList.length && eyeList[shutEye]
              ? eyeList[shutEye]
              : undefined;
          layers.push({
            role: 'eye',
            assetPath: eyeList[eye],
            shutEyeAssetPath: shutPath,
            blinkTimingFrames: shutPath ? [80, 4, 80, 4, 11, 4] : undefined,
            localZOrder: faceOrder++,
          });
        }

        const mouthList = registry.mouths.get(charId);
        if (mouthList && mouth >= 0 && mouth < mouthList.length && mouthList[mouth]) {
          layers.push({
            role: 'mouth',
            assetPath: mouthList[mouth],
            localZOrder: faceOrder++,
          });
        }

        const colorList = registry.colors.get(charId);
        if (colorList && faceColor >= 0 && faceColor < colorList.length && colorList[faceColor] !== '') {
          layers.push({
            role: 'color',
            assetPath: colorList[faceColor],
            localZOrder: faceOrder++,
          });
        }
      }

      const itemList = registry.items.get(charId);
      if (itemList) {
        for (let itemSlot = 1; itemSlot < slotState.items.length; itemSlot++) {
          if (!slotState.items[itemSlot]) continue;
          const itemPath = itemList[itemSlot - 1];
          if (itemPath) {
            layers.push({
              role: 'item',
              assetPath: itemPath,
              localZOrder: 10 + itemSlot,
              itemSlot,
            });
          }
        }
      }

      slotNodes.push({
        nodeType: 'bust',
        slot: slotState.slot,
        charId,
        x: slotState.x,
        y: slotState.y,
        yAuto: slotState.yAuto,
        scale: slotState.scalePercent / 100,
        alpha: slotState.alphaPercent / 100,
        rotation: slotState.rotation,
        zPriority,
        rendersAboveMessageBox,
        layers,
        anim: slotState.anim ? { ...slotState.anim } : null,
        transition: slotState.transition ? { ...slotState.transition } : null,
      });
    }
  }

  slotNodes.sort((a, b) => a.zPriority - b.zPriority);

  const wipeColorRgb =
    WIPE_COLORS_RGB[stage.wipe.colorType] ?? WIPE_COLORS_RGB[0];
  const baseColorRgb =
    MESSAGE_BASE_COLORS_RGB[stage.messageWindow.baseColorIndex] ?? MESSAGE_BASE_COLORS_RGB[0];
  const speakerColorRgb =
    SPEAKER_COLORS_RGB[stage.messageWindow.speakerColorIndex] ?? SPEAKER_COLORS_RGB[0];

  return {
    virtualWidth: VIRTUAL_WIDTH,
    virtualHeight: VIRTUAL_HEIGHT,
    language,
    bgColorRgb: [...stage.bgColor] as [number, number, number],
    bgColorHex: rgbToHex(stage.bgColor),
    background:
      stage.bgResourceId !== null && bgPath
        ? {
            resourceId: stage.bgResourceId,
            assetPath: bgPath,
            zPriority: PRIORITY_BG,
          }
        : null,
    slotNodes,
    wipeOverlay: {
      active: stage.wipe.state === 'out',
      state: stage.wipe.state,
      colorRgb: wipeColorRgb,
      alpha: stage.wipe.state === 'out' ? 1 : 0,
      durationFrames: stage.wipe.durationFrames,
    },
    screenQuake: {
      active: stage.quake.continuousIntensity > 0,
      continuousIntensity: stage.quake.continuousIntensity,
      amplitudePx: stage.quake.continuousIntensity * 10,
    },
    messageLayer: {
      visible: stage.messageWindow.windowStyle !== -1 || stage.messageWindow.messageType === 1,
      windowStyle: stage.messageWindow.windowStyle,
      messageType: stage.messageWindow.messageType,
      secretBox: stage.messageWindow.secretBox,
      boxTexture: stage.messageWindow.secretBox ? 'x00_back' : 'x00',
      nameTexture: stage.messageWindow.secretBox ? 'x07_back' : 'x07',
      baseColorRgb,
      speakerColorRgb,
      zPriorityBox: PRIORITY_MESSAGE_BOX,
      zPriorityText: PRIORITY_MESSAGE_TEXT,
    },
  };
}
