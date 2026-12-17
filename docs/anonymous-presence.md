# Anonymous presence

`client.presence` lets an app share where a phone is inside a stadium without saying whose phone it is. Use it instead of `client.location.createTracker` when the position should not be tied to the signed-in user.

The app still gets what it needs back: the user's zone, the venues nearby and their waits.

## How it works

1. The phone makes a random **token** and scrambles it.
2. While signed in, it asks `presence-passes` to sign the scrambled token. The server checks that the account is allowed one, and signs something it can't read.
3. The phone unscrambles the signature into a **pass**.
4. In the stadium, the phone sends its position to `presence-update` with the token and the pass, and **without its sign-in**. The server can tell the pass is genuine, but not which account it was signed for.

A token is used for 15 minutes at most, then the phone changes to the next one. The method is [RFC 9497](https://www.rfc-editor.org/rfc/rfc9497.html) (ristretto255-SHA512, partially oblivious mode). The time period is the public part, so a pass only works in its own period.

## Use the tracker

```ts
import { Geolocation } from '@capacitor/geolocation';

const tracker = client.presence.createTracker({
  publicKeys: [PRESENCE_PUBLIC_KEY, PRESENCE_SPARE_PUBLIC_KEY],
  storage: secureStorage, // Keychain or Keystore, behind the SDK's TokenStorage interface
  getCurrentPosition: async () => {
    const { coords } = await Geolocation.getCurrentPosition({ enableHighAccuracy: true });
    return { latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy };
  },
  onStateChange: (state) => showStadium(state),
  onError: (error) => console.warn(error),
});

tracker.start();
```

Lyntari provides the public keys at integration. **Build them into the app.** Don't load them from a server: a server that could choose the key could give one phone a key of its own and recognise it.

On every tick (30 seconds by default) the tracker:

- reads the position and compares it with the stadium boundaries **on the phone**. Outside every stadium, the position isn't sent anywhere;
- inside one, reports the position and emits the zone and the venues nearby;
- changes token when it's time, closes the old one first, and tells the server how long the phone has been in its zone, so a change is never counted as a new arrival;
- fetches passes ahead of time, at a random moment, never next to a report.

After `start()`, or when the phone wakes up, the first report waits 5 to 20 seconds. Apps tend to sign in at those moments, and a report right behind a sign-in could be paired with it.

### State

| Field | Meaning |
| --- | --- |
| `sharing` | `on`: reported. `waiting`: about to start, or waiting for a pass. `unavailable`: the server isn't accepting anonymous positions now. `outside`: not in a stadium, nothing sent. |
| `inStadium`, `currentStadiumId` | Which stadium the phone is in. Known without the server. |
| `zoneId`, `zoneName` | The phone's zone, from the latest report. |
| `nearbyVenues` | Same rows as `nearby-venues`. Empty until the first report of a visit. |
| `beacons` | For each reported beacon: its `venue_id` and how close it is (`immediate`, `near`, `far`, `unknown`). |
| `coordinates` | What `getCurrentPosition` returned. It stays on the phone unless `sharing` is `on`. |

When `sharing` is `waiting` or `unavailable`, show venues without a distance or work the distance out on the phone. **Don't fall back to a call that sends the position with the sign-in.**

### Beacons

Pass `getBeacons` to send the iBeacons the phone can hear now with each report. The first 8 are used. Don't also call `client.location.beaconDetection`, which needs the sign-in.

```ts
getBeacons: () => visibleBeacons.map((b) => ({ beacon_uuid: b.uuid, major: b.major, minor: b.minor, rssi: b.rssi, distance: b.distance })),
```

### Stopping, erasing, signing out

```ts
await tracker.stop(); // tells the server this phone has left
const { erased, failed } = await tracker.eraseHistory(); // deletes what it reported in the last day
await tracker.forget(); // on sign-out, without stop(): stops and removes every token and pass from the phone
```

`forget()` doesn't tell the server. "Someone left" in the same second as a sign-out would say who, and the server notices a silent phone by itself.

`eraseHistory()` works because the phone keeps its used tokens for a day. After that they're gone, and nobody can tell which tokens were one phone. Call it before `forget()` when the user deletes their account.

## What your app has to do

- **Ask for the user's age first.** Passes are refused with 403 `age_not_confirmed` until the account has granted the `age_18plus` consent (`client.consent.set`). Ask for a date of birth, work the answer out on the phone, and send only yes or no.
- **Use secure storage.** Whoever holds the passes could pose as that phone until they run out.
- **Keep the position out of everything else.** Analytics, crash reports and push tools can send it with an identity of their own.
- **Decide on suggestions on the phone.** The state has what's needed for "a stand near you has a short wait". Asking the server would tie the position to the user again.
- **Don't make signed-in calls from `onStateChange`.** They would follow each report by a moment and could be paired with it. Load settings when the app starts, or at a random time.

## What it doesn't hide

- The server sees the phone's network address on every request, as any server does.
- In an almost empty stadium, one phone is easy to follow.
- Two tokens used back to back in the same place look like one phone to anyone watching requests as they arrive. They are not linked in what is stored.

## Calling the endpoints yourself

`client.presence.getPasses` and `client.presence.report` are the two calls on their own. `report` never carries the sign-in, even when the client has one. Binary values are base64url without padding. See `openapi.yaml` for every field.

| Error | Meaning |
| --- | --- |
| 503 `presence_off` | Anonymous presence is switched off. Try again later. |
| 403 `age_not_confirmed` | The account hasn't granted `age_18plus`. |
| 403 `bad_pass` | The pass doesn't match the token and period. |
| 403 `pass_not_current` | Too early or too late for this pass. |
| 400 `identity_not_allowed` | A sign-in was sent with a position. |
| 400 `position_missing` | `here` without `latitude` and `longitude`. |
