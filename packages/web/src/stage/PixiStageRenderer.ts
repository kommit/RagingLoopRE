import {
  Application,
  Container,
  Filter,
  GlProgram,
  Graphics,
  Sprite,
  Texture,
  TextureSource,
} from 'pixi.js';
import {
  PRIORITY_MESSAGE_BOX,
  VIRTUAL_HEIGHT,
  VIRTUAL_WIDTH,
  WIPE_COLORS_RGB,
  type ComposedBustNode,
  type ComposedSpriteStudioNode,
  type GameLanguage,
  type SceneGraphSnapshot,
  type VmEffect,
} from '@ragingloop/core';

const WIPE_VERTEX_GLSL = `
in vec2 aPosition;
out vec2 vTextureCoord;

uniform vec4 uInputSize;
uniform vec4 uOutputFrame;
uniform vec4 uOutputTexture;

vec4 filterVertexPosition(void) {
  vec2 position = aPosition * uOutputFrame.zw + uOutputFrame.xy;
  position.x = position.x * (2.0 / uOutputTexture.x) - 1.0;
  position.y = position.y * (2.0 * uOutputTexture.z / uOutputTexture.y) - uOutputTexture.z;
  return vec4(position, 0.0, 1.0);
}

vec2 filterTextureCoord(void) {
  return aPosition * (uOutputFrame.zw * uInputSize.zw);
}

void main(void) {
  gl_Position = filterVertexPosition();
  vTextureCoord = filterTextureCoord();
}
`;

const WIPE_FRAGMENT_GLSL = `
precision mediump float;
in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform float uProgress;
uniform float uSoftness;
uniform vec3 uWipeColor;
uniform float uDirectional;

void main(void) {
  vec4 sceneCol = texture(uTexture, vTextureCoord);
  float sweep = mix(uProgress, clamp((uProgress * (1.0 + uSoftness)) - vTextureCoord.x * uSoftness, 0.0, 1.0), uDirectional);
  vec3 mixedRgb = mix(sceneCol.rgb, uWipeColor, clamp(sweep, 0.0, 1.0));
  finalColor = vec4(mixedRgb, 1.0);
}
`;

interface BlinkRuntimeState {
  key: string;
  frameCounter: number;
  timings: [number, number, number, number, number, number];
  openTexture: Texture;
  shutTexture: Texture | null;
  eyeSprite: Sprite;
}

interface ActiveSlotVisual {
  signature: string;
  container: Container;
  baseX: number;
  baseY: number;
  anim: ComposedBustNode['anim'];
  animElapsedSec: number;
  tween: {
    startX: number;
    startY: number;
    targetX: number;
    targetY: number;
    startAlpha: number;
    targetAlpha: number;
    elapsedSec: number;
    durationSec: number;
  } | null;
  mouthSprite: Sprite | null;
  mouthBaseTexture: Texture | null;
  altMouthTextures: Texture[];
  blink: BlinkRuntimeState | null;
  charId: number;
}

/**
 * PixiJS v8 Stage Renderer implementing `1280×720` virtual canvas, custom GLSL Wipe shader,
 * multi-layer character bust composition (`body`, `brow`, `eye` w/ auto-blink, `mouth` w/ real-time
 * `AnalyserNode` lip-sync, `color`, `item`), authentic `ui/x00` + `ui/x07` window frame layering
 * beneath Slot 9 (`490 < 499`), SpriteStudio mist/date/key animations, and screen quake tweens.
 */
export class PixiStageRenderer {
  private app: Application | null = null;
  private rootStage: Container | null = null;
  private quakeWorld: Container | null = null;
  private bgColorGraphic: Graphics | null = null;
  private bgSprite: Sprite | null = null;
  private lowerSlotsLayer: Container | null = null;
  private spriteStudioLayer: Container | null = null;
  private messageFrameLayer: Container | null = null;
  private messageBoxSprite: Sprite | null = null;
  private nameBoxSprite: Sprite | null = null;
  private upperSlot9Layer: Container | null = null;
  private wipeFallbackGraphic: Graphics | null = null;
  private wipeFilter: Filter | null = null;

  private readonly textureCache = new Map<string, Texture>();
  private readonly inflightTextures = new Map<string, Promise<Texture>>();
  private readonly slotVisuals = new Map<number, ActiveSlotVisual>();

  private currentBgKey = '';
  private currentSpriteStudioKey = '';
  private spriteStudioAnimSec = 0;

  private oneShotQuakeRemainingSec = 0;
  private continuousQuakeAmp = 0;

  private wipeAnim: {
    mode: 'clear' | 'out' | 'in';
    colorRgb: readonly [number, number, number];
    progress: number;
    elapsedSec: number;
    durationSec: number;
  } = {
    mode: 'clear',
    colorRgb: [0, 0, 0],
    progress: 0,
    elapsedSec: 0,
    durationSec: 0,
  };

  private language: GameLanguage = 'ja';
  private messageBoxOpacitySetting = 3; // 0..4
  private uiHidden = false;
  private hasSpeaker = false;
  private getLipSyncLevel: () => number = () => 0;
  private renderGeneration = 0;

  public async mount(
    hostElement: HTMLElement,
    options: { getLipSyncLevel?: () => number } = {},
  ): Promise<void> {
    if (options.getLipSyncLevel) {
      this.getLipSyncLevel = options.getLipSyncLevel;
    }

    const app = new Application();
    await app.init({
      width: VIRTUAL_WIDTH,
      height: VIRTUAL_HEIGHT,
      backgroundAlpha: 1,
      backgroundColor: 0x000000,
      antialias: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      autoDensity: true,
    });

    this.app = app;
    app.canvas.style.width = '100%';
    app.canvas.style.height = '100%';
    app.canvas.style.display = 'block';
    hostElement.innerHTML = '';
    hostElement.appendChild(app.canvas);

    const rootStage = new Container();
    const quakeWorld = new Container();
    const bgColorGraphic = new Graphics();
    const bgSprite = new Sprite(Texture.EMPTY);
    bgSprite.visible = false;

    const lowerSlotsLayer = new Container();
    lowerSlotsLayer.sortableChildren = true;

    const spriteStudioLayer = new Container();
    const messageFrameLayer = new Container();
    const messageBoxSprite = new Sprite(Texture.EMPTY);
    messageBoxSprite.x = 0;
    messageBoxSprite.y = 466;
    messageBoxSprite.visible = false;

    const nameBoxSprite = new Sprite(Texture.EMPTY);
    nameBoxSprite.x = 10;
    nameBoxSprite.y = 396;
    nameBoxSprite.visible = false;
    messageFrameLayer.addChild(messageBoxSprite, nameBoxSprite);

    const upperSlot9Layer = new Container();
    const wipeFallbackGraphic = new Graphics();
    wipeFallbackGraphic.visible = false;

    quakeWorld.addChild(bgColorGraphic, bgSprite, lowerSlotsLayer, spriteStudioLayer);
    rootStage.addChild(quakeWorld, messageFrameLayer, upperSlot9Layer, wipeFallbackGraphic);

    // Attach custom GLSL Wipe shader filter when WebGL renderer is active
    try {
      const glProgram = GlProgram.from({
        vertex: WIPE_VERTEX_GLSL,
        fragment: WIPE_FRAGMENT_GLSL,
      });
      this.wipeFilter = new Filter({
        glProgram,
        resources: {
          wipeUniforms: {
            uProgress: { value: 0, type: 'f32' },
            uSoftness: { value: 0.18, type: 'f32' },
            uWipeColor: { value: new Float32Array([0, 0, 0]), type: 'vec3<f32>' },
            uDirectional: { value: 1, type: 'f32' },
          },
        },
      });
      rootStage.filters = [this.wipeFilter];
    } catch {
      this.wipeFilter = null;
    }

    app.stage.addChild(rootStage);

    this.rootStage = rootStage;
    this.quakeWorld = quakeWorld;
    this.bgColorGraphic = bgColorGraphic;
    this.bgSprite = bgSprite;
    this.lowerSlotsLayer = lowerSlotsLayer;
    this.spriteStudioLayer = spriteStudioLayer;
    this.messageFrameLayer = messageFrameLayer;
    this.messageBoxSprite = messageBoxSprite;
    this.nameBoxSprite = nameBoxSprite;
    this.upperSlot9Layer = upperSlot9Layer;
    this.wipeFallbackGraphic = wipeFallbackGraphic;

    let blinkAccumulator = 0;
    app.ticker.add((ticker) => {
      const dtSec = ticker.deltaMS / 1000;
      blinkAccumulator += dtSec;
      const thirtyHzTicks = Math.floor(blinkAccumulator * 30);
      if (thirtyHzTicks > 0) {
        blinkAccumulator -= thirtyHzTicks / 30;
      }
      this.tickAnimations(dtSec, thirtyHzTicks);
    });
  }

  public destroy(): void {
    if (this.app) {
      this.app.destroy(true, { children: true });
      this.app = null;
    }
    this.slotVisuals.clear();
    this.textureCache.clear();
  }

  public setUiOptions(opts: { opacitySetting: number; hidden: boolean; hasSpeaker: boolean }): void {
    this.messageBoxOpacitySetting = opts.opacitySetting;
    this.uiHidden = opts.hidden;
    this.hasSpeaker = opts.hasSpeaker;
    this.syncMessageFrameVisibility();
  }

  private syncMessageFrameVisibility(): void {
    const alpha = Math.max(0.2, 0.25 * this.messageBoxOpacitySetting);
    if (this.messageBoxSprite) {
      this.messageBoxSprite.alpha = alpha;
    }
    if (this.nameBoxSprite) {
      this.nameBoxSprite.alpha = alpha;
      this.nameBoxSprite.visible = !this.uiHidden && this.hasSpeaker && (this.messageBoxSprite?.visible ?? false);
    }
    if (this.messageFrameLayer) {
      this.messageFrameLayer.visible = !this.uiHidden;
    }
    if (this.upperSlot9Layer) {
      // `MainScene.Hide()` line 2061 hides `bustSprite[9]` along with the message box!
      this.upperSlot9Layer.visible = !this.uiHidden;
    }
  }

  public async loadStreamingTexture(assetPath: string, lang: GameLanguage = this.language): Promise<Texture> {
    const cacheKey = `${lang}:${assetPath}`;
    const cached = this.textureCache.get(cacheKey);
    if (cached) return cached;

    const existing = this.inflightTextures.get(cacheKey);
    if (existing) return existing;

    const promise = (async (): Promise<Texture> => {
      try {
        const res = await fetch(
          `/api/image?path=${encodeURIComponent(assetPath)}&lang=${encodeURIComponent(lang)}`,
        );
        if (!res.ok) return Texture.EMPTY;
        const blob = await res.blob();
        const bitmap = await createImageBitmap(blob);
        const source = TextureSource.from(bitmap);
        const tex = new Texture({ source });
        this.textureCache.set(cacheKey, tex);
        return tex;
      } catch {
        return Texture.EMPTY;
      } finally {
        this.inflightTextures.delete(cacheKey);
      }
    })();

    this.inflightTextures.set(cacheKey, promise);
    return promise;
  }

  public preloadImages(assetPaths: readonly string[], lang: GameLanguage = this.language): void {
    for (const p of assetPaths.slice(0, 24)) {
      void this.loadStreamingTexture(p, lang);
    }
  }

  public triggerWipeTransition(
    mode: 'out' | 'in',
    colorType: number,
    durationUnits: number,
  ): void {
    const colorRgb = WIPE_COLORS_RGB[colorType] ?? WIPE_COLORS_RGB[0];
    const durationSec = Math.max(0.05, durationUnits * 0.1);
    this.wipeAnim = {
      mode,
      colorRgb,
      progress: mode === 'out' ? 0 : 1,
      elapsedSec: 0,
      durationSec,
    };
  }

  public applyVmEffects(effects: readonly VmEffect[]): void {
    for (const eff of effects) {
      if (eff.type === 'quake_once') {
        this.oneShotQuakeRemainingSec = 0.5;
      } else if (eff.type === 'quake_start') {
        this.continuousQuakeAmp = Math.max(4, eff.intensity * 10);
      } else if (eff.type === 'quake_stop') {
        this.continuousQuakeAmp = 0;
      } else if (eff.type === 'tween_move') {
        const vis = this.slotVisuals.get(eff.slot);
        if (vis) {
          vis.tween = {
            startX: vis.container.x,
            startY: vis.container.y,
            targetX: eff.x,
            targetY: eff.y,
            startAlpha: vis.container.alpha,
            targetAlpha: vis.container.alpha,
            elapsedSec: 0,
            durationSec: Math.max(0.05, eff.durationFrames * 0.1),
          };
          vis.baseX = eff.x;
          vis.baseY = eff.y;
        }
      }
    }
  }

  public async applySceneGraph(
    graph: SceneGraphSnapshot,
    options: { animateTransitions?: boolean } = {},
  ): Promise<void> {
    if (!this.app || !this.bgColorGraphic || !this.bgSprite || !this.lowerSlotsLayer || !this.upperSlot9Layer) {
      return;
    }
    const gen = ++this.renderGeneration;
    const animateTransitions = options.animateTransitions ?? true;
    this.language = graph.language;

    // 1. Solid BG color
    const [r, g, b] = graph.bgColorRgb;
    const hexNum = ((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff);
    this.bgColorGraphic.clear().rect(0, 0, VIRTUAL_WIDTH, VIRTUAL_HEIGHT).fill(hexNum);

    // 2. Background CG / Scene Image
    if (graph.background) {
      const nextBgKey = `${graph.language}:${graph.background.assetPath}`;
      if (this.currentBgKey !== nextBgKey) {
        const tex = await this.loadStreamingTexture(graph.background.assetPath, graph.language);
        if (gen !== this.renderGeneration) return;
        this.bgSprite.texture = tex;
        this.bgSprite.x = 0;
        this.bgSprite.y = 0;
        this.bgSprite.visible = tex !== Texture.EMPTY;
        this.currentBgKey = nextBgKey;
      } else {
        this.bgSprite.visible = true;
      }
    } else {
      this.bgSprite.visible = false;
      this.currentBgKey = '';
    }

    // 3. Authentic `x00` / `x00_back` & `x07` / `x07_back` message window frames at priority 490 (below Slot 9!)
    if (this.messageBoxSprite && this.nameBoxSprite) {
      if (graph.messageLayer.visible && graph.messageLayer.messageType === 0) {
        const [boxTex, nameTex] = await Promise.all([
          this.loadStreamingTexture(graph.messageLayer.boxTexture, graph.language),
          this.loadStreamingTexture(graph.messageLayer.nameTexture, graph.language),
        ]);
        if (gen !== this.renderGeneration) return;
        this.messageBoxSprite.texture = boxTex;
        this.messageBoxSprite.visible = boxTex !== Texture.EMPTY;
        this.nameBoxSprite.texture = nameTex;
      } else {
        this.messageBoxSprite.visible = false;
        this.nameBoxSprite.visible = false;
      }
      this.syncMessageFrameVisibility();
    }

    // 4. Screen continuous quake
    this.continuousQuakeAmp = graph.screenQuake.active ? graph.screenQuake.amplitudePx : 0;

    // 5. Reconcile active bust & SpriteStudio slots
    const activeSlotSet = new Set<number>();
    const ssNodes: ComposedSpriteStudioNode[] = [];

    for (const node of graph.slotNodes) {
      if (node.nodeType === 'spritestudio') {
        ssNodes.push(node);
        continue;
      }
      activeSlotSet.add(node.slot);
      await this.syncBustSlot(node, graph.language, animateTransitions, gen);
      if (gen !== this.renderGeneration) return;
    }

    for (const [slotIdx, vis] of Array.from(this.slotVisuals.entries())) {
      if (!activeSlotSet.has(slotIdx)) {
        vis.container.parent?.removeChild(vis.container);
        vis.container.destroy({ children: true });
        this.slotVisuals.delete(slotIdx);
      }
    }

    // 6. Reconcile SpriteStudio visual effects (mist, date transition, key ring/burst)
    await this.syncSpriteStudioNodes(ssNodes, graph.language, gen);
  }

  private async syncBustSlot(
    node: ComposedBustNode,
    lang: GameLanguage,
    animateTransitions: boolean,
    gen: number,
  ): Promise<void> {
    const signature = JSON.stringify({
      c: node.charId,
      l: node.layers.map((x) => [x.role, x.assetPath, x.shutEyeAssetPath, x.itemSlot]),
    });

    const parentLayer =
      node.zPriority > PRIORITY_MESSAGE_BOX ? this.upperSlot9Layer! : this.lowerSlotsLayer!;

    let existing = this.slotVisuals.get(node.slot);
    if (existing && existing.signature === signature) {
      if (existing.container.parent !== parentLayer) {
        existing.container.parent?.removeChild(existing.container);
        parentLayer.addChild(existing.container);
      }
      existing.container.zIndex = node.zPriority;
      existing.container.scale.set(node.scale, node.scale);
      existing.anim = node.anim;
      if (!existing.tween) {
        existing.container.x = node.x;
        existing.container.y = node.y;
        existing.container.alpha = node.alpha;
      }
      existing.baseX = node.x;
      existing.baseY = node.y;
      return;
    }

    // Load all layer textures + alternative mouth frames for real-time lip-sync in parallel!
    const charPrefix = node.layers[0]?.assetPath.split('/')[0] ?? '';
    const layerTextures = await Promise.all(
      node.layers.map(async (layer) => {
        const mainTex = await this.loadStreamingTexture(layer.assetPath, lang);
        const shutTex = layer.shutEyeAssetPath
          ? await this.loadStreamingTexture(layer.shutEyeAssetPath, lang)
          : null;
        return { layer, mainTex, shutTex };
      }),
    );

    // Also opportunistically fetch `0_mouth` and `1_mouth` for lip-sync if character uses separate mouth sprites
    let altMouths: Texture[] = [];
    const hasMouthLayer = node.layers.some((l) => l.role === 'mouth');
    if (hasMouthLayer && /^\d{2}$/.test(charPrefix)) {
      const [m0, m1] = await Promise.all([
        this.loadStreamingTexture(`${charPrefix}/0_mouth`, lang),
        this.loadStreamingTexture(`${charPrefix}/1_mouth`, lang),
      ]);
      altMouths = [m0, m1].filter((t) => t !== Texture.EMPTY);
    }

    if (gen !== this.renderGeneration) return;

    if (existing) {
      existing.container.parent?.removeChild(existing.container);
      existing.container.destroy({ children: true });
      this.slotVisuals.delete(node.slot);
    }

    const container = new Container();
    container.sortableChildren = true;
    container.zIndex = node.zPriority;
    container.scale.set(node.scale, node.scale);

    let mouthSprite: Sprite | null = null;
    let mouthBaseTexture: Texture | null = null;
    let blink: BlinkRuntimeState | null = null;

    for (const { layer, mainTex, shutTex } of layerTextures) {
      if (mainTex === Texture.EMPTY) continue;
      const spr = new Sprite(mainTex);
      // Proven M3 equivalence: every part shares top-left Pivot `(0, 0)` inside the scaled `BODY` container!
      spr.anchor.set(0, 0);
      spr.x = 0;
      spr.y = 0;
      spr.zIndex = layer.localZOrder;
      container.addChild(spr);

      if (layer.role === 'mouth') {
        mouthSprite = spr;
        mouthBaseTexture = mainTex;
      } else if (layer.role === 'eye' && shutTex && shutTex !== Texture.EMPTY) {
        blink = {
          key: layer.assetPath,
          frameCounter: Math.floor(Math.random() * 45),
          timings: [
            50 + Math.floor(Math.random() * 60),
            4,
            50 + Math.floor(Math.random() * 60),
            4,
            10 + Math.floor(Math.random() * 3),
            4,
          ],
          openTexture: mainTex,
          shutTexture: shutTex,
          eyeSprite: spr,
        };
      }
    }

    // Handle entrance fade / directional slide (`MainScene.ImgBust` lines 1727-1751)
    let startX = node.x;
    let startY = node.y;
    let startAlpha = node.alpha;
    let tweenDurationSec = 0;

    if (animateTransitions && node.transition && !existing) {
      const { direction, fadeFrames, moveFrames } = node.transition;
      if (direction === 1) startX = VIRTUAL_WIDTH;
      else if (direction === 2) startY = VIRTUAL_HEIGHT;
      else if (direction === 3) startX = -480;
      else if (direction === 4) startY = -480;

      if (fadeFrames > 0) {
        startAlpha = 0;
        tweenDurationSec = Math.max(tweenDurationSec, fadeFrames * 0.1);
      }
      if (direction !== 0 && moveFrames > 0) {
        tweenDurationSec = Math.max(tweenDurationSec, moveFrames * 0.1);
      }
    }

    container.x = startX;
    container.y = startY;
    container.alpha = startAlpha;
    parentLayer.addChild(container);

    existing = {
      signature,
      container,
      baseX: node.x,
      baseY: node.y,
      anim: node.anim,
      animElapsedSec: 0,
      tween:
        tweenDurationSec > 0
          ? {
              startX,
              startY,
              targetX: node.x,
              targetY: node.y,
              startAlpha,
              targetAlpha: node.alpha,
              elapsedSec: 0,
              durationSec: tweenDurationSec,
            }
          : null,
      mouthSprite,
      mouthBaseTexture,
      altMouthTextures: altMouths,
      blink,
      charId: node.charId,
    };
    this.slotVisuals.set(node.slot, existing);
  }

  private async syncSpriteStudioNodes(
    ssNodes: readonly ComposedSpriteStudioNode[],
    lang: GameLanguage,
    gen: number,
  ): Promise<void> {
    if (!this.spriteStudioLayer) return;
    const key = ssNodes.map((n) => `${n.slot}:${n.descriptor.ssId}`).join('|');
    if (key === this.currentSpriteStudioKey) return;
    this.currentSpriteStudioKey = key;
    this.spriteStudioAnimSec = 0;

    this.spriteStudioLayer.removeChildren().forEach((c) => c.destroy({ children: true }));

    for (const ss of ssNodes) {
      const { effectKind, variant, fallbackUiImage } = ss.descriptor;
      if (effectKind === 'mist_overlay') {
        const mistGroup = new Container();
        mistGroup.label = 'mist_overlay';
        const tint =
          variant === 'evening' ? 0xd96b43 : variant === 'night' ? 0x3b4d7a : 0xdde5ee;
        const baseAlpha = variant === 'night' ? 0.34 : 0.28;
        for (let band = 0; band < 3; band++) {
          const g = new Graphics();
          for (let blob = 0; blob < 7; blob++) {
            const cx = (blob * 260 + band * 130) % (VIRTUAL_WIDTH + 300) - 100;
            const cy = 140 + band * 190 + ((blob * 53) % 90);
            g.ellipse(cx, cy, 290, 120).fill({ color: tint, alpha: baseAlpha * 0.55 });
          }
          mistGroup.addChild(g);
        }
        this.spriteStudioLayer.addChild(mistGroup);
      } else if (effectKind === 'date_transition' && fallbackUiImage) {
        const tex = await this.loadStreamingTexture(fallbackUiImage, lang);
        if (gen !== this.renderGeneration) return;
        if (tex !== Texture.EMPTY) {
          const card = new Container();
          card.label = 'date_transition';
          const spr = new Sprite(tex);
          spr.anchor.set(0.5, 0.5);
          spr.x = VIRTUAL_WIDTH / 2;
          spr.y = VIRTUAL_HEIGHT / 2;
          card.addChild(spr);
          this.spriteStudioLayer.addChild(card);
        }
      } else if (effectKind === 'key_effect') {
        const ring = new Container();
        ring.label = 'key_effect';
        ring.x = VIRTUAL_WIDTH / 2;
        ring.y = VIRTUAL_HEIGHT / 2;
        const g = new Graphics();
        const color = variant === 'key_burst' ? 0xff4d4d : 0xeab308;
        g.circle(0, 0, variant === 'key_burst' ? 210 : 150).stroke({
          color,
          width: 3,
          alpha: 0.72,
        });
        g.circle(0, 0, variant === 'key_burst' ? 165 : 115).stroke({
          color: 0xffffff,
          width: 1.5,
          alpha: 0.45,
        });
        ring.addChild(g);
        this.spriteStudioLayer.addChild(ring);
      }
    }
  }

  private tickAnimations(dtSec: number, thirtyHzTicks: number): void {
    // 1. Wipe shader / overlay tween
    if (this.wipeAnim.durationSec > 0) {
      this.wipeAnim.elapsedSec += dtSec;
      const t = Math.min(1, this.wipeAnim.elapsedSec / this.wipeAnim.durationSec);
      this.wipeAnim.progress = this.wipeAnim.mode === 'out' ? t : 1 - t;
      if (t >= 1) {
        this.wipeAnim.durationSec = 0;
        if (this.wipeAnim.mode === 'in') {
          this.wipeAnim.mode = 'clear';
          this.wipeAnim.progress = 0;
        }
      }
    }

    if (this.wipeFilter) {
      const uniforms = this.wipeFilter.resources.wipeUniforms.uniforms;
      uniforms.uProgress = this.wipeAnim.progress;
      uniforms.uWipeColor[0] = this.wipeAnim.colorRgb[0] / 255;
      uniforms.uWipeColor[1] = this.wipeAnim.colorRgb[1] / 255;
      uniforms.uWipeColor[2] = this.wipeAnim.colorRgb[2] / 255;
    } else if (this.wipeFallbackGraphic) {
      if (this.wipeAnim.progress > 0.001) {
        const [r, g, b] = this.wipeAnim.colorRgb;
        const hex = ((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff);
        this.wipeFallbackGraphic
          .clear()
          .rect(0, 0, VIRTUAL_WIDTH, VIRTUAL_HEIGHT)
          .fill({ color: hex, alpha: this.wipeAnim.progress });
        this.wipeFallbackGraphic.visible = true;
      } else {
        this.wipeFallbackGraphic.visible = false;
      }
    }

    // 2. Screen Quake (`#Quake` & `#QuakeStart`)
    if (this.quakeWorld) {
      let amp = this.continuousQuakeAmp;
      if (this.oneShotQuakeRemainingSec > 0) {
        this.oneShotQuakeRemainingSec = Math.max(0, this.oneShotQuakeRemainingSec - dtSec);
        amp = Math.max(amp, 26 * (this.oneShotQuakeRemainingSec / 0.5));
      }
      if (amp > 0) {
        this.quakeWorld.x = (Math.random() * 2 - 1) * amp;
        this.quakeWorld.y = (Math.random() * 2 - 1) * amp;
      } else {
        this.quakeWorld.x = 0;
        this.quakeWorld.y = 0;
      }
    }

    // 3. Per-slot tweens, `#ImgAnim` motion, 30Hz eye blinking, and real-time lip-sync!
    const lipLevel = this.getLipSyncLevel();

    for (const vis of this.slotVisuals.values()) {
      let offsetX = 0;
      let offsetY = 0;

      if (vis.tween) {
        vis.tween.elapsedSec += dtSec;
        const rawT = Math.min(1, vis.tween.elapsedSec / vis.tween.durationSec);
        // `easeOutCubic` matching `MainScene.cs` line 1393
        const ease = 1 - Math.pow(1 - rawT, 3);
        vis.container.x = vis.tween.startX + (vis.tween.targetX - vis.tween.startX) * ease;
        vis.container.y = vis.tween.startY + (vis.tween.targetY - vis.tween.startY) * ease;
        vis.container.alpha =
          vis.tween.startAlpha + (vis.tween.targetAlpha - vis.tween.startAlpha) * rawT;
        if (rawT >= 1) {
          vis.tween = null;
        }
      } else {
        if (vis.anim) {
          vis.animElapsedSec += dtSec;
          const bx = vis.anim.vector === 1 || vis.anim.vector === 3;
          const by = vis.anim.vector === 2 || vis.anim.vector === 3;
          if (vis.anim.animType === 2 && vis.anim.speed > 0) {
            const ang = ((10 * vis.animElapsedSec * Math.PI * 2) / vis.anim.speed);
            if (bx) offsetX = Math.cos(ang) * vis.anim.velocity;
            if (by) offsetY = Math.sin(ang) * vis.anim.velocity;
          } else if (vis.anim.animType === 3) {
            if (bx) offsetX = (Math.random() * 2 - 1) * 4;
            if (by) offsetY = (Math.random() * 2 - 1) * 4;
          } else if (vis.anim.animType === 1) {
            const pulse = Math.abs(Math.sin(vis.animElapsedSec * Math.max(1, vis.anim.speed))) * vis.anim.velocity * 0.25;
            if (bx) offsetX = pulse;
            if (by) offsetY = pulse;
          }
        }
        vis.container.x = vis.baseX + offsetX;
        vis.container.y = vis.baseY + offsetY;
      }

      // 30fps Eye Blink cycle (`SpriteBase.FixedUpdate` lines 90-106)
      if (vis.blink && vis.blink.shutTexture && thirtyHzTicks > 0) {
        vis.blink.frameCounter += thirtyHzTicks;
        const totalCycle = vis.blink.timings.reduce((acc, v) => acc + v, 0);
        const modFrame = vis.blink.frameCounter % totalCycle;
        let accum = 0;
        let phase = 0;
        for (phase = 0; phase < vis.blink.timings.length; phase++) {
          accum += vis.blink.timings[phase];
          if (modFrame <= accum) break;
        }
        vis.blink.eyeSprite.texture =
          phase % 2 === 1 ? vis.blink.shutTexture : vis.blink.openTexture;
      }

      // Real-time `AnalyserNode` Lip-Sync on mouth sprite
      if (vis.mouthSprite && vis.mouthBaseTexture && vis.altMouthTextures.length >= 2) {
        if (lipLevel > 0.14) {
          // Alternate between open mouth (`1_mouth`) and base mouth based on live voice energy
          vis.mouthSprite.texture = vis.altMouthTextures[1];
        } else if (lipLevel > 0.04) {
          vis.mouthSprite.texture = vis.altMouthTextures[0];
        } else {
          vis.mouthSprite.texture = vis.mouthBaseTexture;
        }
      }
    }

    // 4. SpriteStudio mist drift / key rotation
    if (this.spriteStudioLayer && this.spriteStudioLayer.children.length > 0) {
      this.spriteStudioAnimSec += dtSec;
      for (const child of this.spriteStudioLayer.children) {
        if (child.label === 'mist_overlay') {
          child.children.forEach((band, idx) => {
            const dir = idx % 2 === 0 ? 1 : -1;
            band.x = Math.sin(this.spriteStudioAnimSec * (0.22 + idx * 0.09)) * 48 * dir;
          });
        } else if (child.label === 'key_effect') {
          child.rotation = this.spriteStudioAnimSec * 0.65;
          const pulse = 1 + Math.sin(this.spriteStudioAnimSec * 3.2) * 0.04;
          child.scale.set(pulse, pulse);
        } else if (child.label === 'date_transition') {
          const intro = Math.min(1, this.spriteStudioAnimSec / 0.45);
          child.alpha = intro;
        }
      }
    }
  }
}
