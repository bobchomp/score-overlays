// An in-memory OBS for the "Set up OBS" tests: remembers the scenes, inputs, video and profile settings that
// requests create or change, so a second run can see what the first one made. Not a test file itself.
export function fakeObs({
  scenes = { Scene: [] },          // scene -> [sourceName, ...] bottom to top
  inputs = {},                     // name -> { kind, settings }
  program = 'Scene',
  video = { baseWidth: 1920, baseHeight: 1080, outputWidth: 1280, outputHeight: 720, fpsNumerator: 30, fpsDenominator: 1 },
  devices = { dshow_input: [], wasapi_input_capture: [] }, // kind -> [{ itemName, itemValue }]
  profile = { 'Output.Mode': 'Simple' },
  bufferActive = null,             // null: Replay Buffer not available (turned off in the profile)
  outputsActive = false,           // e.g. streaming: video settings can't change
  special = {},                    // global audio, e.g. { desktop1: 'Desktop Audio' } (also add it to inputs)
  vcamActive = false,              // the Virtual Camera running
  vcamDevices = null,              // kind -> devices listed only while another fake's Virtual Camera runs: { kind, list, when: () => bool }
} = {}) {
  let nextId = 1;
  const st = {
    scenes: new Map(Object.entries(scenes).map(([n, list]) => [n, list.map(s => ({ sourceName: s, sceneItemId: nextId++ }))])),
    inputs: new Map(Object.entries(inputs)), program, video: { ...video }, profile: { ...profile }, bufferActive, vcamActive, log: [], muted: new Set(), transforms: {},
  };
  const fail = (msg, code = 600) => { throw Object.assign(new Error(msg), { code }); };
  const scene = name => st.scenes.get(name) || fail(`No scene "${name}"`);
  const handlers = {
    GetInputKindList: () => ({ inputKinds: ['browser_source', 'ffmpeg_source', ...Object.keys(devices)] }),
    GetSceneList: () => ({ currentProgramSceneName: st.program, scenes: [...st.scenes.keys()].map(sceneName => ({ sceneName })) }),
    SetCurrentProgramScene: ({ sceneName }) => { scene(sceneName); st.program = sceneName; },
    CreateScene: ({ sceneName }) => { if (st.scenes.has(sceneName)) fail('exists', 601); st.scenes.set(sceneName, []); },
    RemoveScene: ({ sceneName }) => { scene(sceneName); st.scenes.delete(sceneName); },
    GetSceneItemList: ({ sceneName }) => ({
      sceneItems: scene(sceneName).map((it, i) => ({ ...it, sceneItemIndex: i, inputKind: st.inputs.get(it.sourceName)?.kind, sourceType: 'OBS_SOURCE_TYPE_INPUT', isGroup: false, sceneItemEnabled: true })),
    }),
    CreateInput: ({ sceneName, inputName, inputKind, inputSettings }) => {
      if (st.inputs.has(inputName)) fail('exists', 601);
      const list = scene(sceneName);
      st.inputs.set(inputName, { kind: inputKind, settings: { ...inputSettings } });
      const item = { sourceName: inputName, sceneItemId: nextId++ };
      list.push(item); // new sources go on top, as in OBS
      return { sceneItemId: item.sceneItemId };
    },
    RemoveInput: ({ inputName }) => {
      st.inputs.delete(inputName);
      for (const list of st.scenes.values()) for (let i = list.length - 1; i >= 0; i--) if (list[i].sourceName === inputName) list.splice(i, 1);
    },
    CreateSceneItem: ({ sceneName, sourceName }) => {
      if (!st.inputs.has(sourceName)) fail('No source');
      const item = { sourceName, sceneItemId: nextId++ };
      scene(sceneName).push(item);
      return { sceneItemId: item.sceneItemId };
    },
    RemoveSceneItem: ({ sceneName, sceneItemId }) => {
      const list = scene(sceneName);
      list.splice(list.findIndex(it => it.sceneItemId === sceneItemId), 1);
    },
    SetSceneItemTransform: ({ sceneItemId, sceneItemTransform }) => { st.transforms[sceneItemId] = { ...(st.transforms[sceneItemId] || {}), ...sceneItemTransform }; },
    // an input's size comes from its `size: [w, h]` (none: not known, e.g. a camera that isn't open)
    GetSceneItemTransform: ({ sceneName, sceneItemId }) => {
      const it = scene(sceneName).find(i => i.sceneItemId === sceneItemId) || fail('No scene item');
      const [sw, sh] = st.inputs.get(it.sourceName)?.size || [0, 0];
      const t = { positionX: 0, positionY: 0, alignment: 5, rotation: 0, scaleX: 1, scaleY: 1, boundsType: 'OBS_BOUNDS_NONE', boundsWidth: 0, boundsHeight: 0, ...(st.transforms[sceneItemId] || {}) };
      return { sceneItemTransform: { ...t, sourceWidth: sw, sourceHeight: sh, width: sw * t.scaleX, height: sh * t.scaleY } };
    },
    GetVirtualCamStatus: () => ({ outputActive: st.vcamActive }),
    StopVirtualCam: () => { st.vcamActive = false; },
    StartVirtualCam: () => { if (st.vcamActive) fail('Output already active.', 500); st.vcamActive = true; },
    SetSceneItemIndex: ({ sceneName, sceneItemId, sceneItemIndex }) => {
      const list = scene(sceneName);
      const i = list.findIndex(it => it.sceneItemId === sceneItemId);
      const [it] = list.splice(i, 1);
      list.splice(sceneItemIndex, 0, it);
    },
    GetInputList: ({ inputKind }) => ({ inputs: [...st.inputs].filter(([, v]) => !inputKind || v.kind === inputKind).map(([inputName, v]) => ({ inputName, inputKind: v.kind })) }),
    GetInputSettings: ({ inputName }) => {
      const i = st.inputs.get(inputName) || fail(`No source "${inputName}"`);
      return { inputSettings: i.settings, inputKind: i.kind };
    },
    SetInputSettings: ({ inputName, inputSettings, overlay = true }) => {
      const i = st.inputs.get(inputName) || fail(`No source "${inputName}"`);
      i.settings = overlay ? { ...i.settings, ...inputSettings } : { ...inputSettings };
    },
    GetInputPropertiesListPropertyItems: ({ inputName }) => {
      const kind = st.inputs.get(inputName).kind;
      const extra = vcamDevices && vcamDevices.kind === kind && vcamDevices.when() ? vcamDevices.list : [];
      return { propertyItems: [...(devices[kind] || []), ...extra] };
    },
    GetSpecialInputs: () => ({ ...special }),
    GetInputVolume: ({ inputName }) => (/capture|dshow|wasapi/.test(st.inputs.get(inputName)?.kind || '') ? { inputVolumeMul: 1 } : fail('no audio', 604)),
    GetInputMute: ({ inputName }) => ({ inputMuted: st.muted.has(inputName) }),
    SetInputMute: ({ inputName, inputMuted }) => { st.inputs.get(inputName) || fail(`No source "${inputName}"`); if (inputMuted) st.muted.add(inputName); else st.muted.delete(inputName); },
    GetVideoSettings: () => ({ ...st.video }),
    SetVideoSettings: v => { if (outputsActive || st.bufferActive) fail('Video settings cannot be changed while an output is active.', 503); Object.assign(st.video, v); },
    GetProfileParameter: ({ parameterCategory, parameterName }) => ({ parameterValue: st.profile[`${parameterCategory}.${parameterName}`] ?? null }),
    SetProfileParameter: ({ parameterCategory, parameterName, parameterValue }) => { st.profile[`${parameterCategory}.${parameterName}`] = parameterValue; },
    GetReplayBufferStatus: () => (st.bufferActive === null ? fail('Replay buffer is not available.', 604) : { outputActive: st.bufferActive }),
    StartReplayBuffer: () => { if (st.bufferActive === null) fail('Replay buffer is not available.', 604); st.bufferActive = true; },
    StopReplayBuffer: () => { st.bufferActive = false; },
  };
  return {
    st,
    status: { connected: true, error: null },
    calls: type => st.log.filter(l => l.type === type),
    async call(type, data = {}) {
      st.log.push({ type, data });
      const h = handlers[type] || fail(`Unknown request ${type}`, 204);
      return (await h(data)) || {};
    },
    items: name => scene(name).map(it => it.sourceName),
  };
}
