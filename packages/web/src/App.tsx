import { useEffect, useRef, useState } from 'react';
import {
  LOCALIZED_STRINGS,
  ScenarioVM,
  collectLookaheadAssets,
  composeSceneGraph,
  createDefaultGlobalState,
  type VmYieldEvent,
} from '@ragingloop/core';
import { AudioEngine } from './audio/AudioEngine.js';
import { GameAssetClient } from './services/gameAssetClient.js';
import { PixiStageRenderer } from './stage/PixiStageRenderer.js';

export function App() {
  const pixiHostRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<PixiStageRenderer | null>(null);
  const audioRef = useRef<AudioEngine>(new AudioEngine());
  const clientRef = useRef<GameAssetClient>(new GameAssetClient());
  const vmRef = useRef<ScenarioVM | null>(null);

  const [ready, setReady] = useState(false);
  const [currentEvent, setCurrentEvent] = useState<VmYieldEvent | null>(null);

  useEffect(() => {
    let cancelled = false;
    const renderer = new PixiStageRenderer();
    rendererRef.current = renderer;

    (async () => {
      if (!pixiHostRef.current) return;
      await renderer.mount(pixiHostRef.current, {
        getLipSyncLevel: () => audioRef.current.getVoiceLipSyncLevel(),
      });
      const meta = await clientRef.current.loadMetadata('ja');
      await clientRef.current.preloadCoreScenarios('ja');
      if (cancelled) return;

      const globalState = createDefaultGlobalState('ja');
      audioRef.current.setRegistries(meta.soundRegistry, globalState.settings);

      const vm = new ScenarioVM({
        loadScript: (name) => clientRef.current.getCachedScenario('ja', name),
        globalState,
        chartPointMap: meta.chartEngine.chartPointMap,
        saveWhitelistMap: meta.chartEngine.saveWhitelistMap,
      });
      vm.startNewSession('scenario01_start', LOCALIZED_STRINGS.ja.chartEntryLabels[0]);
      vmRef.current = vm;
      setReady(true);

      const ev = vm.step();
      setCurrentEvent(ev);
      const graph = composeSceneGraph(vm.sessionState.stage, meta.resourceRegistry, 'ja');
      await renderer.applySceneGraph(graph);
      const pre = collectLookaheadAssets({
        scriptName: vm.sessionState.scriptName,
        lineIndex: vm.sessionState.lineIndex,
        loadScript: (name) => clientRef.current.getCachedScenario('ja', name),
        resourceRegistry: meta.resourceRegistry,
        soundRegistry: meta.soundRegistry,
      });
      renderer.preloadImages(pre.images, 'ja');
      audioRef.current.preloadClips(pre.audio);
    })();

    return () => {
      cancelled = true;
      renderer.destroy();
    };
  }, []);

  return (
    <div className="viewport-root">
      <div className="stage-frame" onClick={() => audioRef.current.unlockFromGesture()}>
        <div ref={pixiHostRef} className="pixi-host" />
        {!ready && (
          <div style={{ position: 'absolute', inset: 0, zIndex: 10, display: 'grid', placeItems: 'center' }}>
            正在载入休水舞台与音频流…
          </div>
        )}
        {ready && currentEvent?.kind === 'dialogue' && (
          <div
            style={{
              position: 'absolute',
              left: '19%',
              right: '8%',
              bottom: '9%',
              zIndex: 5,
              pointerEvents: 'none',
            }}
          >
            {currentEvent.richText.plainText}
          </div>
        )}
      </div>
    </div>
  );
}
