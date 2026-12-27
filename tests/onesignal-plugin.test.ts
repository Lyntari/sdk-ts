/**
 * `initialize()` against the real OneSignal Cordova plugin, version 5.
 *
 * The plugin's own JavaScript runs here. Only its native side is made up:
 * `cordova.exec`, which keeps the callbacks the plugin registers. So an API
 * name that the plugin doesn't have fails here, which a hand-written mock can't
 * show.
 */

import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PushSubscriptions } from '../src/push-subscriptions/module.js';

type Callback = (value?: unknown) => void;

const PLUGIN = 'onesignal-cordova-plugin';
const require = createRequire(import.meta.url);
const scope = globalThis as { window?: unknown; OneSignal?: unknown };

let native: Record<string, Callback[]>;
let executed: string[];

/** What the phone sends for a tapped notification. */
const tap = (additionalData?: Record<string, unknown>) => {
  // The native side keeps one callback, however often a listener is added.
  native.addNotificationClickListener![0]!({
    result: {},
    notification: { notificationId: 'os-1', title: 'T', body: 'B', rawPayload: '{}', additionalData },
  });
};

function setup() {
  const notificationEvent = vi.fn().mockResolvedValue({});
  const onNotificationOpened = vi.fn();
  const module = new PushSubscriptions({
    saveSubscription: vi.fn().mockResolvedValue({}),
    notificationEvent,
    getUserId: () => 'u-1',
    onUserIdChange: () => () => undefined,
  });
  module.initialize({ appId: 'app-1', getPlatform: () => 'android', onNotificationOpened });
  return { module, notificationEvent, onNotificationOpened };
}

beforeEach(() => {
  native = {};
  executed = [];
  scope.window = {
    cordova: {
      exec: (ok: Callback, _fail: Callback, _service: string, action: string) => {
        executed.push(action);
        (native[action] ??= []).push(ok);
      },
    },
  };
  for (const file of Object.keys(require.cache)) {
    if (file.includes(PLUGIN)) delete require.cache[file];
  }
  scope.OneSignal = require(PLUGIN); // the module, as Cordova puts it on `window`
});

afterEach(() => {
  delete scope.window;
  delete scope.OneSignal;
});

describe('PushSubscriptions with the OneSignal Cordova plugin 5', () => {
  it('hears a tap: calls onNotificationOpened and reports opened, once', () => {
    const { notificationEvent, onNotificationOpened } = setup();
    expect(executed).toContain('init');

    const data = { venue_id: 'v-1', notification_id: 'n-1', trigger_type: 'wait_time_drop' };
    tap(data);

    expect(onNotificationOpened.mock.calls).toEqual([[{ data, notificationId: 'n-1' }]]);
    expect(notificationEvent.mock.calls).toEqual([
      [{ notification_id: 'n-1', event_type: 'opened', timestamp_ms: expect.any(Number), meta: data }],
    ]);
  });

  it('hands over a notification without data, and reports nothing', () => {
    const { notificationEvent, onNotificationOpened } = setup();
    tap(undefined);
    expect(onNotificationOpened).toHaveBeenCalledWith({ data: {}, notificationId: undefined });
    expect(notificationEvent).not.toHaveBeenCalled();
  });

  it('is deaf after stop()', () => {
    const { module, onNotificationOpened } = setup();
    module.stop();
    tap({ notification_id: 'n-1' });
    expect(onNotificationOpened).not.toHaveBeenCalled();
  });
});
