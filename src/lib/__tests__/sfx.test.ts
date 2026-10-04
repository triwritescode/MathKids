import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';

// Hoisted above the imports by babel-jest. The native module "exists"; one fake
// player per created sound.
jest.mock('expo', () => ({ requireOptionalNativeModule: () => ({}) }));
jest.mock('expo-audio', () => ({
  setAudioModeAsync: jest.fn(() => Promise.resolve()),
  createAudioPlayer: jest.fn(() => ({
    play: jest.fn(),
    seekTo: jest.fn(() => Promise.resolve()),
  })),
}));

const created = () => jest.mocked(createAudioPlayer).mock.results.map((r) => r.value);

// sfx.ts keeps its players in module state — load a fresh copy per test, with
// the settings store from the same module registry.
// (require, not import: jest.isolateModules is synchronous.)
/* eslint-disable @typescript-eslint/no-require-imports */
function load(soundOn = true) {
  let sfx!: typeof import('@/lib/sfx');
  jest.isolateModules(() => {
    const { useSettings } = require('@/state/settings') as typeof import('@/state/settings');
    useSettings.setState({ soundOn });
    sfx = require('@/lib/sfx');
  });
  return sfx;
}
/* eslint-enable @typescript-eslint/no-require-imports */

beforeEach(() => jest.clearAllMocks());

it('preloads every effect once, mixing with other audio', () => {
  const { initSfx } = load();
  initSfx();
  initSfx();
  expect(createAudioPlayer).toHaveBeenCalledTimes(4);
  expect(setAudioModeAsync).toHaveBeenCalledTimes(1);
  expect(setAudioModeAsync).toHaveBeenCalledWith(
    expect.objectContaining({ interruptionMode: 'mixWithOthers', playsInSilentMode: false })
  );
});

it('rewinds and plays the requested effect', () => {
  const { playSfx } = load();
  playSfx('correct');
  const player = created()[0]; // 'correct' is created first
  expect(player.seekTo).toHaveBeenCalledWith(0);
  expect(player.play).toHaveBeenCalledTimes(1);
});

it('stays silent when sound is turned off', () => {
  const { playSfx } = load(false);
  playSfx('levelup');
  expect(createAudioPlayer).not.toHaveBeenCalled();
});

it('never throws when a sound fails to load', () => {
  jest.mocked(createAudioPlayer).mockImplementationOnce(() => {
    throw new Error('no audio device');
  });
  const { playSfx } = load();
  expect(() => playSfx('correct')).not.toThrow();
  expect(() => playSfx('buy')).not.toThrow();
});

it('stays silent (no crash) when the expo-audio native module is missing', () => {
  let sfx!: typeof import('@/lib/sfx');
  jest.isolateModules(() => {
    jest.doMock('expo', () => ({ requireOptionalNativeModule: () => null }));
    jest.doMock('expo-audio', () => {
      throw new Error("Cannot find native module 'ExpoAudio'");
    });
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    sfx = require('@/lib/sfx');
  });
  expect(() => sfx.initSfx()).not.toThrow();
  expect(() => sfx.playSfx('correct')).not.toThrow();
});
