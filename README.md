# Twitch CleanFeed

**Retired at v1.2.9.** The browser userscript source and releases remain public for reference. GiginoTV’s userscript is the recommended browser alternative. CleanFeed 2.0.0 brings GiginoTV’s ad-blocking engine to StreamNook on Windows and Android Plugin Preview. [GiginoTV/Twitch-Adblock](https://github.com/GiginoTV/Twitch-Adblock) · [Twitch CleanFeed 2.0.0 for StreamNook](https://github.com/MrCool-888/streamnook-cleanfeed/releases/tag/v2.0.0)

**Legacy v1.2.9:** [Archived install file][install-script] · [Release archive](https://github.com/MrCool-888/twitch-cleanfeed/releases)

[install-script]: https://raw.githubusercontent.com/MrCool-888/twitch-cleanfeed/v1.2.9/twitch-cleanfeed.user.js

## Legacy installation reference

These instructions are retained for existing users of the archived browser script. The repository's update metadata and URLs are preserved for reference.

1. Install a userscript extension such as **Violentmonkey**.
2. Click **Archived install file** above, then confirm installation in your extension.
3. Disable other Twitch ad-blocking userscripts and refresh Twitch.

If you already have a copy installed, its userscript extension may still check the preserved update URL. The archived repository has no planned browser userscript updates. If you install this archived copy, disable any other copy to avoid running both. If the link only shows code, replace the entire source of your existing script and save it.

## What to expect

- Keeps the quality you select in Twitch whenever a clean compatible feed offers it. Choose **Source** in Twitch's Quality menu for the broadcaster's resolution.
- Shows a status message when replacing ads or waiting for clean content. Click the white **CleanFeed toggle** in the bottom-right player controls to show or hide it. No slash means **On**; a slash means **Off**. Your choice is saved.
- If no clean stream is available, playback may pause or buffer. Some ads may still get through; this is experimental.

Version 1.1.6 restores your saved unmuted setting if Twitch starts the stream muted after a page refresh. Saved mute and zero-volume settings are respected. Recovery runs only during startup, waits for playback, and yields to mouse/touch or keyboard input. If your browser denies audible autoplay, playback continues muted and you can unmute normally.

Version 1.2.0 detects Twitch's current Amazon and DCM creative labels and ad source markers, withholds ad prefetch URLs, and checks playlists fetched as `Request` or `URL` objects. An anonymous picture-by-picture backup can keep video playing at up to 360p during a break. CleanFeed checks that backup for ads and waits if no clean feed is available.

Version 1.2.1 resumes when Twitch's dated markers and complete segments confirm that live video has returned. Old ad entries can stay in the rolling playlist after that point. CleanFeed checks for the selected Source quality before using a warmed lower-resolution backup. It also tries Twitch's full-quality PlayStation feed for ads soon after opening a channel.

Version 1.2.2 requests a fresh playback session once if an ad hold prevents the player from starting for about 45 seconds. When Twitch provides a new master playlist, CleanFeed uses its new media URLs.

Version 1.2.3 keeps polling the same session while Twitch publishes new segments during an ad break. A startup retry now requires 45 seconds without playlist progress, so CleanFeed can resume live video without restarting a break that is still advancing.

Version 1.2.4 also retries a player that stops receiving playlists during a midstream ad hold. The retry preserves the selected quality and runs once per stall. The player can recover again after clean playback has resumed.

Version 1.2.5 blocks Twitch's separate video ads and stream-display ads even while the main playlist is clean or waiting. When Twitch reuses a hidden video element for live content, CleanFeed restores its original display and mute settings.

Version 1.2.6 checks Twitch's public web and embed feeds during ad holds. Either feed can supply Source quality when its live playlist advances and matches the current codec. The public probes use their own playback tokens and omit website session headers and cookies.

Version 1.2.7 prepares the public embed session while the main stream is playing. CleanFeed keeps the published segment timing when it switches to a compatible backup. If a midstream hold leaves the player stuck, recovery reuses the player and its playback token.

Version 1.2.8 refreshes the native playlist sooner during ad holds and can use a recent backup that advances the live edge. The waiting message hides as soon as the video resumes. A midstream ad hold triggers a retry only when Twitch has stopped the player and disabled Play.

Version 1.2.9 can try a second compatible rendition within the same backup feed and search deadline. Anonymous Twitch backups request compatible codecs for higher-resolution streams. If the usual feeds have no usable video, CleanFeed also checks an anonymous web picture-in-picture feed.

Need help or want the technical details? Expand the guide below.

<details>
<summary><strong>Full guide: troubleshooting, settings, tests, and credits</strong></summary>

[Archived install file][install-script] · [Release archive](https://github.com/MrCool-888/twitch-cleanfeed/releases) · [License](./LICENSE) · [Attribution](./NOTICE)

Browser adaptation of [ryykitty/twitch-patched](https://github.com/ryykitty/twitch-patched/tree/ac1d3cbe090a482a256219938e6b77211319c95b), with quality-aware direct playback and strict handling of detected stream ads.

### Install the complete file

1. Open `twitch-cleanfeed.user.js` in Notepad and copy all its contents.
2. Open the script in Violentmonkey's dashboard. Select all the old code with Ctrl+A, paste the complete new file, then save with Ctrl+S. Enable this installation and disable older copies or other Twitch playback-rewriting scripts.
3. Refresh Twitch. The script must run in the **page** context at **document start**; both settings are in its metadata. Remove any user override that selects `content` injection. For Violentmonkey Manifest V2, enable **Synchronous page mode** in advanced settings if available. See [Violentmonkey's injection documentation](https://violentmonkey.github.io/api/metadata-block/).

Replace the entire source. A previously submitted saved copy combined old and replacement lines, creating duplicate variable declarations and an unmatched brace; that prevented the script from starting. Copying the complete file avoids retaining those obsolete lines.

Version 1.1.1 added explicit download and update URLs pointing to this repository. They remain in the archived script for existing installations. [Violentmonkey’s update documentation](https://violentmonkey.github.io/api/metadata-block/#downloadurl) describes the metadata behavior.

### The actual backup-rejection bug

Version 1.0.2 treated a generic `CLASS="twitch-trigger"` date-range marker as evidence of ads. A read-only probe of Dantes found this generic marker in all three alternate contexts, alongside eight live segments with known broadcast sequence numbers and no stitched-ad identifiers. The parser incorrectly rejected those playlists.

Version 1.1.0 accepts the generic trigger. It continues to detect actual stitched-ad markers, Twitch ad attributes, ad segment titles/paths, and cue-out markers. After the fix, all three captured media playlists parse as supported live content. This verifies the parser correction, not an end-to-end browser ad break.

### Strict mode is now the default

When an ad is detected, the script first tries clean compatible direct streams. If those searches fail, it **withholds the detected ad playlist** and polls for clean content instead of returning the original ad playlist.

The banner says **Ads withheld — waiting for clean live content** when the video is also waiting. Playback can buffer or pause if Twitch supplies no clean compatible stream. CleanFeed retries the player once after 45 seconds without playlist progress if startup is stalled or Twitch has stopped playback midstream and disabled Play. Individual playlist requests time out after 90 seconds without progress. Navigation or request cancellation stops the pending request.

Strict mode governs media playlists the script intercepts and identifies as ads. It cannot guarantee that every separate client-side ad path is prevented or that a new unknown ad format will be recognized. The Android patch's native authentication/token service and native eligibility hooks cannot be installed directly in a browser. Its source also returns original media when no safe backup exists; this browser's default strict fallback intentionally differs.

To restore the optional native-ad fallback, run this on Twitch and refresh:

```js
localStorage.setItem('twitchDirect_allowNativeAds', 'true');
```

To restore strict mode, remove that setting and refresh:

```js
localStorage.removeItem('twitchDirect_allowNativeAds');
```

### Quality and transport

- Direct backup sessions use `mobile_feed` on the Android platform and `popout` on the web platform. `autoplay` and Android `picture-by-picture` provide lower-resolution options during ad breaks. Compatible full-quality sources take priority, and every backup must advance playback. The picture-by-picture request uses anonymous playback.
- Resolution, frame rate, and codec matching guide selection. The native quality ladder remains intact; compatible lower quality may be used if full quality is unavailable. The script cannot force a rendition that Twitch does not supply.
- Warm backup polling starts during live playback and runs roughly every two seconds after each probe finishes. CleanFeed can reuse media fetched in the last two seconds when it adds a newer broadcast segment. Backup requests bypass HTTP caches. Searches have a 2.2-second budget and count toward the native playlist refresh interval.
- One forward-moving broadcast sequence/timestamp timeline governs source switching. Published URLs stay stable and source/map changes receive HLS discontinuities. Ad transitions do not force player reloads or insert empty video segments.
- GraphQL header capture now handles `Request` objects and seeds newly created workers with previously captured headers. Native request objects still pass through unchanged.
- Twitch's browser client-ad refusal hook is checked again after success so it can recover if Twitch resets its manager. A declined hook is not proof that every client ad was prevented.

To keep the selected resolution and frame rate during a break, set `twitchAdSolutions_preferLowQualityBackup` to `'false'` in Twitch's localStorage and refresh. CleanFeed waits if it cannot find a clean feed at that quality. Remove the key to allow lower-quality backups again.

### Live delay (v1.1.2)

Replacement feeds can already be behind Twitch’s native feed. A total delay of 4–7 seconds in 7TV does not mean the script added that much delay. This release reduces avoidable delay from stale cached media and excess buffered video; it cannot remove upstream delivery delay.

After a clean ad replacement, gentle catch-up uses 1.05–1.08× playback when at least 3.5 seconds of contiguous video is buffered. It returns to normal speed at 2.5 seconds of buffered video, and stops on a stall, pause, seek, stale playback status, or channel change. It yields to other playback-speed controls and does not seek or reload the player. Catch-up can continue for up to 45 seconds after native playback returns. It respects an explicitly disabled Twitch low-latency setting.

`window.twitchCleanFeedStatus().catchUp` reports the controller state and `bufferedAheadSeconds`. That value measures playable buffer ahead of the current position, not the broadcaster delay shown by 7TV.

To disable this script’s catch-up, run `localStorage.setItem('twitchDirect_catchUp', 'false')` on Twitch. Remove that key to enable it again.

Regression tests cover stale/non-advancing media refresh, cache bypass, playable buffer reserves, interruption, speed ownership, disjoint buffer ranges, stale status, opt-out, and recovery to native playback.

### Status and diagnostics

Version 1.1.5 makes the **CleanFeed toggle** in the bottom-right player controls show or hide the top-left status message immediately. There is no settings panel. The icon stays white: **no slash = On; slash = Off.** Hover text and the accessible button label also report On/Off. Enter or Space activates it. This changes only the message; ad blocking stays active. The setting survives refreshes and player/control replacements. Before the control row loads, the toggle appears just above the bottom-right controls. Turning it on does not revive an expired status.

The canonical script and release asset are **`twitch-cleanfeed.user.js`**; tests are **`test-cleanfeed.cjs`**. `twitch-direct-session.user.js` is an identical compatibility copy for previously installed scripts checking the old update URL. Install only one copy. Both use the same name and namespace. New updates point to the CleanFeed filename. The namespace and preference keys retain their older internal names so existing installations and saved choices continue to work.

When this repository was active, existing users could upgrade through Violentmonkey’s **Check for updates**. A fresh manual installation when changing from the old Twitch Direct Session name may create a second copy; disable the older script if you install that way. [Violentmonkey’s metadata documentation](https://violentmonkey.github.io/api/metadata-block/#name) explains installation identity.

In Twitch's F12 Console, select the **top** execution context and type:

```js
window.twitchCleanFeedStatus()
```

The result includes version, strict mode, playlist outcome, backup context/quality, client-ad gate state, and per-context probe results. These diagnostics exclude tokens and signed media URLs. Probe states distinguish clean media, ads in the backup, no compatible rendition, unsupported media, missing live sequences, cooldowns, and token/master/media request failures. The old `window.twitchDirectStatus()` name remains an alias for compatibility. Console messages beginning `[DIRECT]` give additional detail.

The banner shows **checking replacement streams**, **ad playlist replaced** with context and quality, or **ads withheld** while waiting. Under the optional native-ad policy, it may report **no clean replacement; native playback**. It hides when clean native playback returns or playlist updates stop. Selecting a clean playlist does not by itself prove that the video decoded successfully.

If `twitchCleanFeedStatus is not a function`, first verify the latest version is installed and enabled, refresh, and select the main page console context. Violentmonkey's generic **Syntax error?** warning can also indicate an injection failure. See the [maintainer's explanation](https://github.com/violentmonkey/violentmonkey/discussions/1744).

### Validation

94 automated tests passed with Node.js 24. Coverage includes standalone video ads, current creative labels, ad prefetch rejection, anonymous backup requests, fallback rendition selection, warm handoffs, stable segment timing, native refresh timing, strict waiting and cancellation, playback-aware status and recovery, Source-quality selection and page-refresh audio restoration.

A controlled ad handoff using Jynxzi's live video in Helium stayed at 1080p60 with the same player and playback session. The HLS target duration stayed at 6 seconds despite a test ad playlist declaring 10 seconds. The player reported 1.19 seconds of live latency before the switch and a peak of 1.34 seconds during the handoff.

During a real Jynxzi ad break in a signed-in Helium preview, v1.2.6 decoded the public embed fallback at 1080p60 for at least 35 seconds. The other available feeds carried ads. After the main feed returned, playback continued at 1080p60.

In a signed-in preview on Jynxzi, v1.2.5 hid a separate test video and stream-display ad wrapper during a real playlist hold. The test video returned to its original display and mute settings when it changed to a live source. The main video element kept its settings.

A signed-in Helium test on Jynxzi reproduced a midstream stall on v1.2.3. Twitch stopped requesting playlists and disabled Play. In a controlled reproduction with v1.2.4, the same signed-in player requested one fresh session at the 45-second timeout and resumed at 1080p60 Source.

An anonymous Helium test of v1.2.2 on Jynxzi encountered a startup ad break on the main feed and all five backups. In v1.2.3, a simulated advancing break continued past 90 seconds and recovered at 1080p60 Source on the original session. A simulated frozen playlist triggered one fresh session and also recovered at 1080p60.

Replays of two December 2026 Twitch ad breaks withheld 88 playlist responses containing ad URLs and resumed when clean media returned. Each included an early ad-prefetch poll, which was also checked with a clean backup present. Live anonymous checks found playable 360p picture-by-picture media and rejected a picture-by-picture playlist carrying ads. [December ad break fixtures](https://github.com/ryanbr/TwitchAdSolutions/tree/v68.5.112/tests/fixtures)

The 1.2.1 recovery check replayed five December breaks. Playback resumed earlier in four and at the same point in the fifth. The relay returned zero known ad segment or ad prefetch URLs in the replays. [December ad break fixtures](https://github.com/ryanbr/TwitchAdSolutions/tree/v68.5.112/tests/fixtures)

The 1.2.1 Helium test decoded Jynxzi at 1080p60 Source. A controlled playlist test on the live stream switched to a clean 1920×1080 backup and returned to the main stream at that resolution. A separate opening session buffered when Twitch marked every available feed as carrying ads.

Read-only network requests obtained HTTP 200 token, master, and media responses for Dantes in all three contexts. The sampled renditions were 284x160 (`mobile_feed`), 1280x720 (`popout`), and 640x360 (`autoplay`); these samples are not claims about the full available quality ladders. The fixed parser accepted each captured playlist.

Run the repository tests with Node.js:

```text
node --check twitch-cleanfeed.user.js
node --test test-cleanfeed.cjs
```

### Attribution and license

Android adaptation source: `ryykitty/twitch-patched`, commit `ac1d3cbe090a482a256219938e6b77211319c95b`, especially `PlaylistSessions.java`, `AdRuntime.java`, `HlsPlaylist.java`, and `LiveWindow.java`.

The picture-by-picture backup and live segment title checks reference Lurk's Twitch Android patch. [Lurk Morphe Patches v1.24.0](https://github.com/jordanwoodson/lurk-morphe-patches/tree/7bbb53fc02bc3c7937b4d3b6c291d5f95525b157)

Browser transport derives from the supplied vaft v68.5.7 and local stability changes. The client-ad gate derives from [scamorza/TwitchAdBlock](https://github.com/scamorza/TwitchAdBlock/blob/a1453021869b43870e30fac4c384d09b60bef435/vaft.user.js), commit `a1453021869b43870e30fac4c384d09b60bef435`.

GPL version 3 applies to this adaptation. Retain LICENSE, NOTICE, and TwitchAdBlock-MIT.txt when redistributing. The repository contains the unminified userscript source and runnable tests. This independent project is not endorsed by the upstream maintainers.

</details>

Licensed under [GPL-3.0](./LICENSE). Upstream credits and license notices are in [NOTICE](./NOTICE).

## Disclaimer

This project was built with AI assistance. Bugs, missed ads, lower quality, or buffering are possible. It is an independent project, not affiliated with Twitch or the upstream projects.
