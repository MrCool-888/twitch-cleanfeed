const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { test } = require('node:test');
const source = fs.readFileSync(path.join(__dirname, './twitch-cleanfeed.user.js'), 'utf8');
function fn(name) {
    const start = source.search(new RegExp(`^    (?:async )?function ${name}\\(`, 'm'));
    assert(start >= 0, name);
    return source.slice(start, source.indexOf('\n    }', start) + 6);
}
const BASE = 'https://video-weaver.test.hls.ttvnw.net/live/main.m3u8';
const target = { Resolution: '1920x1080', FrameRate: 60, Codecs: 'avc1.4D402A,mp4a.40.2', Url: BASE };
function live(seq, prefix = 'main', count = 2, date = null, map = null) {
    let text = `#EXTM3U\n#EXT-X-VERSION:${map ? 6 : 3}\n#EXT-X-TARGETDURATION:2\n#EXT-X-TWITCH-LIVE-SEQUENCE:${seq}\n`;
    if (date) text += '#EXT-X-PROGRAM-DATE-TIME:' + date + '\n';
    if (map) text += '#EXT-X-MAP:URI="' + map + '"\n';
    for (let i = 0; i < count; i++) text += '#EXTINF:2,live\n' + prefix + (seq + i) + '.ts\n';
    return text;
}
const AD = '#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXT-X-DATERANGE:ID="stitched-ad",CLASS="twitch-stitched-ad"\n#EXTINF:5,ad\nad.ts\n';
function master(type, variants = [{ res: '1920x1080', fps: 60 }]) {
    return '#EXTM3U\n' + variants.map(v => `#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=${v.res},FRAME-RATE=${v.fps ?? 60},CODECS="${v.codec || target.Codecs}"\nhttps://video-weaver.test.hls.ttvnw.net/${type}/${v.url || v.res}.m3u8\n`).join('');
}
const names = ['declareOptions', 'createStreamInfo', 'parseAttributes', 'videoCodecFamily',
    'getStreamVariantsForResolution', 'getStreamVariantForResolution', 'getStreamUrlForResolution', 'getAnonymousWebPlayerType',
    'backupQualityKey', 'backupQualityScore', 'isFullQualityBackup',
    'fetchBackupText', 'probeBackupType', 'searchSourceBackups', 'findBackupStream', 'directSessionIsActive',
    'watchDirectBackup', 'reportDirectAdStatus', 'directProbeStatus', 'directWaitDelay',
    'processDirectPlaylist', 'processM3U8', 'createDirectHlsTools'];
function setup(plans = {}) {
    const messages = [], tokens = [], requests = [];
    const ctx = vm.createContext({ console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout,
        setInterval, clearInterval, Request, Response, Headers, URL, URLSearchParams, Blob, AbortController, Date, Map, Set, Uint8Array, atob, crypto,
        postMessage: message => messages.push(message) });
    ctx.window = ctx; ctx.self = ctx;
    ctx.directAdStatus = { clientAdGate: 'checking' };
    vm.runInContext(names.map(fn).join('\n') + '\ndeclareOptions(globalThis); const DirectHls = createDirectHlsTools(); globalThis.HLS = DirectHls;', ctx);
    // Retain coverage of the optional native-ad policy as well as strict tests below.
    ctx.StrictAdBlocking = false;
    const info = ctx.createStreamInfo('test', master('native'), '?allow_source=true');
    info.Urls[BASE] = target;
    ctx.StreamInfos.test = info;
    ctx.StreamInfosByUrl[BASE] = info;
    ctx.getAccessToken = async (channel, type) => {
        tokens.push(type);
        return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { signature: 'test', value: type } } }));
    };
    const realFetch = async url => {
        requests.push(String(url));
        const u = new URL(url);
        const type = u.hostname === 'usher.ttvnw.net' ? u.searchParams.get('token') : u.pathname.split('/')[1];
        const plan = plans[type] || {};
        if (plan.hang && u.hostname !== 'usher.ttvnw.net') return new Promise(() => {});
        if (u.hostname === 'usher.ttvnw.net') return new Response(master(type, plan.variants));
        const mediaPlan = plan.media?.[u.pathname.split('/').at(-1).replace(/\.m3u8$/, '')] || plan;
        return new Response(mediaPlan.clean ? live(mediaPlan.seq ?? 100, type, 14) : AD);
    };
    // Playback tests deliberately avoid real recurring browser timers.
    ctx.watchDirectBackup = () => {};
    return { ctx, info, messages, tokens, requests, realFetch, plans, hls: ctx.HLS };
}
test('token requests follow Android platform selection and use a full GraphQL document', async () => {
    const s = setup(), bodies = [];
    s.ctx.gqlRequest = body => { bodies.push(body); return Promise.resolve(new Response('{}')); };
    vm.runInContext(fn('getAccessToken'), s.ctx);
    for (const type of ['mobile_feed', 'popout', 'autoplay', 'site-ps4']) await s.ctx.getAccessToken('test', type);
    assert.deepEqual(bodies.map(b => b.variables.platform), ['android', 'web', 'android', 'ps4']);
    assert.equal(bodies.at(-1).variables.playerType, 'site');
    assert(bodies.every(b => b.query.includes('playerBackend: "mediaplayer"')));
});
test('public backup token requests omit the Twitch website session', async () => {
    const s = setup();
    s.ctx.AuthorizationHeader = 'OAuth synthetic-test';
    s.ctx.GQLDeviceID = 'synthetic-device';
    s.ctx.ClientIntegrityHeader = 'synthetic-integrity';
    s.ctx.ClientSession = 'synthetic-session';
    s.ctx.ClientVersion = 'synthetic-version';
    s.ctx.pendingFetchRequests = new Map();
    let sent;
    s.ctx.postMessage = message => {
        sent = message.value;
        const pending = s.ctx.pendingFetchRequests.get(sent.id);
        clearTimeout(pending.timeoutId);
        s.ctx.pendingFetchRequests.delete(sent.id);
        pending.resolve(new Response('{}'));
    };
    vm.runInContext(fn('getAccessToken') + '\n' + fn('gqlRequest'), s.ctx);
    await s.ctx.getAccessToken('test', 'picture-by-picture');
    assert.equal(sent.url, 'https://gql.twitch.tv/gql');
    assert.equal(sent.options.credentials, 'omit');
    assert.deepEqual(Object.keys(sent.options.headers).sort(), ['Client-ID', 'Content-Type']);
    assert.deepEqual(JSON.parse(sent.options.body).variables,
        { channelName: 'test', params: { platform: 'android', playerType: 'picture-by-picture' } });
    await s.ctx.getAccessToken('test', 'site-anonymous');
    assert.equal(sent.options.credentials, 'omit');
    assert.deepEqual(Object.keys(sent.options.headers).sort(), ['Client-ID', 'Content-Type']);
    assert.equal(sent.options.headers['Client-ID'], s.ctx.ClientID);
    assert.deepEqual(JSON.parse(sent.options.body).variables,
        { channelName: 'test', params: { platform: 'web', playerType: 'site', playerBackend: 'mediaplayer' } });
    await s.ctx.getAccessToken('test', 'picture-by-picture-anonymous');
    assert.equal(sent.options.credentials, 'omit');
    assert.deepEqual(Object.keys(sent.options.headers).sort(), ['Client-ID', 'Content-Type']);
    assert.deepEqual(JSON.parse(sent.options.body).variables,
        { channelName: 'test', params: { platform: 'web', playerType: 'picture-by-picture', playerBackend: 'mediaplayer' } });
});

test('a clean public embed feed keeps Source while the public web feed carries ads', async () => {
    const s = setup({ 'embed-anonymous': { clean: true }, mobile_feed: { clean: true, variants: [{ res: '640x360', fps: 30 }] } });
    s.info.UsherParams = '?allow_source=false&supported_codecs=h264,h265,av1,evil&allow_4k=true&play_session_id=synthetic-signed-session&parent_domains=www.twitch.tv';
    s.ctx.StrictAdBlocking = true;
    const anonymousRequests = [];
    const fetch = (url, options) => {
        if (String(url).includes('embed-anonymous')) anonymousRequests.push({ url: new URL(url), options });
        return s.realFetch(url);
    };
    const output = await s.ctx.processM3U8(BASE, AD, fetch);
    assert.match(output, /embed-anonymous100\.ts/);
    assert.doesNotMatch(output, /ad\.ts/);
    assert.equal(s.messages.at(-1).resolution, '1920x1080');
    assert.equal(s.messages.at(-1).frameRate, 60);
    assert.equal(anonymousRequests.length, 2);
    assert.equal(anonymousRequests[0].url.pathname, '/api/v2/channel/hls/test.m3u8');
    const masterParams = anonymousRequests[0].url.searchParams;
    assert.equal(masterParams.get('player_type'), 'embed');
    assert.equal(masterParams.get('allow_source'), 'true');
    assert.equal(masterParams.get('supported_codecs'), 'h264,h265,av1');
    assert.equal(masterParams.get('allow_4k'), 'true');
    assert(!masterParams.has('play_session_id') && !masterParams.has('parent_domains'));
    assert.deepEqual([...masterParams.keys()].sort(), ['allow_4k', 'allow_audio_only', 'allow_source', 'p', 'player_type', 'sig', 'supported_codecs', 'token'].sort());
    assert(anonymousRequests.every(request => request.options.credentials === 'omit'));
    assert.equal(s.info.DirectProbeStatus['site-anonymous'].state, 'backup-has-ads');
});

test('page header capture handles Request objects without changing the native request', async () => {
    const s = setup(), messages = [], nativeCalls = [];
    s.ctx.postTwitchWorkerMessage = (key, value) => messages.push({ key, value });
    s.ctx.fetch = (input, init) => { nativeCalls.push({ input, init }); return Promise.resolve(new Response('{}')); };
    vm.runInContext(fn('maskAsNative') + '\n' + fn('hookFetch'), s.ctx);
    s.ctx.hookFetch();
    const request = new Request('https://gql.twitch.tv/gql', { method: 'POST', body: '{}',
        headers: { 'X-Device-Id': 'synthetic-device', Authorization: 'OAuth synthetic-test', 'Client-Integrity': 'synthetic-integrity' } });
    await s.ctx.fetch(request);
    assert.equal(nativeCalls[0].input, request);
    assert.equal(messages.find(m => m.key === 'UpdateDeviceId').value, 'synthetic-device');
    assert.equal(messages.find(m => m.key === 'UpdateAuthorizationHeader').value, 'OAuth synthetic-test');
    assert.equal(messages.find(m => m.key === 'UpdateClientIntegrityHeader').value, 'synthetic-integrity');
});
test('mobile_feed is tried first and can preserve full resolution/frame rate', async () => {
    const s = setup({ mobile_feed: { clean: true } });
    const backup = await s.ctx.findBackupStream(s.info, target, s.realFetch);
    assert.equal(s.tokens[0], 'mobile_feed');
    assert.equal(backup.type, 'mobile_feed');
    assert.equal(backup.variant.Resolution, '1920x1080');
    assert.equal(backup.variant.FrameRate, 60);
    assert(backup.playlist.supported);
});
test('a failed preferred rendition falls through to a second ranked compatible rendition', async () => {
    const s = setup({ mobile_feed: {
        variants: [
            { res: '1920x1080', fps: 60, url: 'wrong-codec', codec: 'hvc1.1.6.L120.90' },
            { res: '1920x1080', fps: 60, url: 'preferred' },
            { res: '1920x1080', fps: 60, url: 'clean-alternate' }
        ],
        media: { preferred: { clean: false }, 'clean-alternate': { clean: true, seq: 101 } }
    } });
    const result = await s.ctx.probeBackupType(s.info, 'mobile_feed', target, s.realFetch, Date.now() + 1000, s.info.AdBreakGeneration);
    assert.equal(result.variant.Url.split('/').at(-1), 'clean-alternate.m3u8');
    assert(result.playlist.supported);
    const mediaPaths = s.requests.filter(url => url.includes('/mobile_feed/')).map(url => new URL(url).pathname);
    assert.deepEqual(mediaPaths, ['/mobile_feed/preferred.m3u8', '/mobile_feed/clean-alternate.m3u8']);
});
test('a second rendition cannot extend the original backup search deadline', async () => {
    const s = setup();
    let now = Date.now();
    s.ctx.Date = { now: () => now, parse: Date.parse };
    s.info.BackupEncodingsM3U8Cache.mobile_feed = master('mobile_feed', [
        { res: '1920x1080', url: 'preferred' }, { res: '1920x1080', url: 'alternate' }
    ]);
    s.info.BackupMasterFetchedAt.mobile_feed = now;
    const deadline = now + 1000;
    const requests = [];
    const result = await s.ctx.probeBackupType(s.info, 'mobile_feed', target, async url => {
        requests.push(new URL(url).pathname);
        now = deadline;
        return new Response(AD);
    }, deadline, s.info.AdBreakGeneration);
    assert.equal(result, null);
    assert.deepEqual(requests, ['/mobile_feed/preferred.m3u8']);
});
test('matching popout quality beats an earlier low-quality mobile_feed result', async () => {
    const s = setup({ mobile_feed: { clean: true, variants: [{ res: '854x480', fps: 30 }] }, popout: { clean: true } });
    assert.equal((await s.ctx.findBackupStream(s.info, target, s.realFetch)).type, 'popout');
});
test('a matching Source group wins when two compatible renditions have the same resolution and frame rate', () => {
    const s = setup();
    const rendition = '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=60,CODECS="avc1.4D402A,mp4a.40.2",VIDEO=';
    const variants = '#EXTM3U\n' + rendition + '"other"\nhttps://video-weaver.test.hls.ttvnw.net/other.m3u8\n' +
        rendition + '"chunked"\nhttps://video-weaver.test.hls.ttvnw.net/source.m3u8\n';
    assert(s.ctx.getStreamVariantForResolution(variants, { ...target, Video: 'chunked' }).Url.endsWith('/source.m3u8'));
    assert(s.ctx.getStreamVariantForResolution(variants, { ...target, Video: 'other' }).Url.endsWith('/other.m3u8'));
});
test('warm backups are scoped to the selected video group and codec', () => {
    const s = setup();
    const source = { ...target, Video: 'chunked', Codecs: 'hvc1.1.6.L120.90' };
    assert.notEqual(s.ctx.backupQualityKey(source), s.ctx.backupQualityKey({ ...source, Video: '1440p60' }));
    assert.notEqual(s.ctx.backupQualityKey(source), s.ctx.backupQualityKey({ ...source, Codecs: 'hev1.1.6.L120.90' }));
});
test('the best usable resolution wins across backup contexts when Source is unavailable', async () => {
    const low = { clean: true, variants: [{ res: '284x160', fps: 30 }] };
    const s = setup({ mobile_feed: low, autoplay: { clean: true, variants: [{ res: '640x360', fps: 30 }] } });
    assert.equal((await s.ctx.findBackupStream(s.info, target, s.realFetch)).type, 'autoplay');
    const sourceOnly = setup({ mobile_feed: low });
    sourceOnly.ctx.PreferLowQualityBackup = false;
    assert.equal(await sourceOnly.ctx.findBackupStream(sourceOnly.info, target, sourceOnly.realFetch), null);
});
test('autoplay is last resort and can be disabled', async () => {
    const s = setup({ autoplay: { clean: true, variants: [{ res: '640x360', fps: 30 }] } });
    assert.equal((await s.ctx.findBackupStream(s.info, target, s.realFetch)).type, 'autoplay');
    assert.deepEqual(s.tokens, ['mobile_feed', 'popout', 'embed-anonymous', 'autoplay']);
    const disabled = setup({ autoplay: { clean: true } });
    disabled.ctx.PreferLowQualityBackup = false;
    assert.equal(await disabled.ctx.findBackupStream(disabled.info, target, disabled.realFetch), null);
    assert(!disabled.tokens.includes('autoplay'));
});
test('a fresh picture-by-picture stream can replace ads when the full-quality backup is stale', async () => {
    const s = setup({ mobile_feed: { clean: true, seq: 88 },
        'picture-by-picture': { clean: true, seq: 102, variants: [{ res: '640x360', fps: 30 }] } });
    s.ctx.StrictAdBlocking = true;
    await s.ctx.processM3U8(BASE, live(100), s.realFetch);
    const out = await s.ctx.processM3U8(BASE, AD, s.realFetch);
    assert(out.includes('picture-by-picture102.ts'));
    assert(!out.includes('ad.ts'));
    assert.equal(s.info.DirectProbeStatus.mobile_feed.state, 'stale-media');
    assert.equal(s.messages.at(-1).activeBackupPlayerType, 'picture-by-picture');
    assert(!s.tokens.includes('picture-by-picture-anonymous'));
    const masterUrl = s.requests.map(url => new URL(url)).find(url => url.searchParams.get('player_type') === 'picture-by-picture');
    assert.match(masterUrl.searchParams.get('play_session_id'), /^[0-9a-f]{32}$/);
});
test('anonymous web PiP is requested only after Source, Android PiP, and regular fallbacks fail', async () => {
    const s = setup({
        mobile_feed: { clean: false }, popout: { clean: false },
        'site-anonymous': { clean: false }, 'embed-anonymous': { clean: false },
        autoplay: { clean: false }, 'picture-by-picture': { clean: false },
        'picture-by-picture-anonymous': { clean: true, seq: 102 }
    });
    s.ctx.StrictAdBlocking = true;
    s.ctx.StrictAdWaitLimitMs = 0;
    const output = await s.ctx.processM3U8(BASE, AD, s.realFetch);
    assert.match(output, /picture-by-picture-anonymous102\.ts/);
    const urls = s.requests.map(url => new URL(url));
    const androidMaster = urls.findIndex(url => url.searchParams.get('token') === 'picture-by-picture');
    const anonymousMaster = urls.findIndex(url => url.searchParams.get('token') === 'picture-by-picture-anonymous');
    assert(androidMaster >= 0 && anonymousMaster > androidMaster, s.requests.join('\n'));
    const publicMaster = urls[anonymousMaster];
    assert.equal(publicMaster.pathname, '/api/v2/channel/hls/test.m3u8');
    assert.equal(publicMaster.searchParams.get('player_type'), 'picture-by-picture');
    assert(!publicMaster.searchParams.has('play_session_id'));
    const tokenIndex = s.tokens.indexOf('picture-by-picture-anonymous');
    assert(tokenIndex >= 0);
    assert.equal(s.messages.at(-1).activeBackupPlayerType, 'picture-by-picture-anonymous');
});
test('anonymous web master derives safe codec and 4K hints from a HEVC target', async () => {
    const t = { ...target, Resolution: '2560x1440', Codecs: 'hvc1.1.6.L120.90,mp4a.40.2' };
    const s = setup({ 'site-anonymous': { clean: true,
        variants: [{ res: '2560x1440', fps: 60, codec: t.Codecs }] } });
    s.info.ResolutionList = [t];
    s.info.UsherParams = '?supported_codecs=evil&play_session_id=private-session&parent_domains=private.example';
    const found = await s.ctx.probeBackupType(s.info, 'site-anonymous', t, s.realFetch,
        Date.now() + 1000, s.info.AdBreakGeneration);
    assert(found);
    const masterUrl = s.requests.map(url => new URL(url)).find(url => url.searchParams.get('token') === 'site-anonymous');
    assert.equal(masterUrl.searchParams.get('supported_codecs'), 'h265');
    assert.equal(masterUrl.searchParams.get('allow_4k'), 'true');
    assert(!masterUrl.searchParams.has('play_session_id') && !masterUrl.searchParams.has('parent_domains'));
});
test('an ad soon after opening a channel can use a fresh full-quality PlayStation feed', async () => {
    const s = setup({ 'site-ps4': { clean: true } });
    s.ctx.StrictAdBlocking = true;
    s.ctx.StrictAdWaitLimitMs = 0;
    const out = await s.ctx.processM3U8(BASE, AD, s.realFetch);
    assert(out.includes('site-ps4100.ts'));
    assert.equal(s.messages.at(-1).resolution, '1920x1080');
    const master = s.requests.map(url => new URL(url)).find(url => url.searchParams.get('token') === 'site-ps4');
    assert.equal(master.searchParams.get('player_type'), 'site');
    assert.match(master.searchParams.get('play_session_id'), /^[0-9a-f]{32}$/);

    const later = setup({ popout: { clean: true }, 'site-ps4': { clean: true } });
    later.info.StartedAt = Date.now() - 91_000;
    await later.ctx.processM3U8(BASE, AD, later.realFetch);
    assert(!later.tokens.includes('site-ps4'));
    assert.equal(later.messages.at(-1).activeBackupPlayerType, 'popout');
});
test('unsupported backup formats and missing broadcast sequences are not spliced', async () => {
    const s = setup();
    s.info.BackupEncodingsM3U8Cache.mobile_feed = master('mobile_feed');
    s.info.BackupMasterFetchedAt.mobile_feed = Date.now();
    const bad = '#EXTM3U\n#EXTINF:2,live\nlive.ts\n';
    assert.equal(await s.ctx.probeBackupType(s.info, 'mobile_feed', target,
        async () => new Response(bad), Date.now() + 1000, 0), null);
});
test('video codec matching distinguishes HVC1 and HEV1', () => {
    const s = setup();
    const m = master('test', [{ res: '1920x1080', codec: 'hev1.1.6.L120.90' }]);
    assert.equal(s.ctx.getStreamVariantForResolution(m, { ...target, Codecs: 'hvc1.1.6.L120.90' }), null);
});
test('direct context warmup is permitted outside an ad break', async () => {
    const s = setup({ mobile_feed: { clean: true } });
    assert.equal(s.info.IsShowingAd, false);
    assert.equal((await s.ctx.findBackupStream(s.info, target, s.realFetch)).type, 'mobile_feed');
});
test('overlapping rendition requests coalesce a backup search', async () => {
    const s = setup({ mobile_feed: { clean: true } });
    const [a, b] = await Promise.all([s.ctx.findBackupStream(s.info, target, s.realFetch), s.ctx.findBackupStream(s.info, target, s.realFetch)]);
    assert.equal(a.type, b.type);
    assert.equal(s.tokens.filter(t => t === 'mobile_feed').length, 1);
});
test('idle/channel-replaced sessions cannot commit late backup results', async () => {
    const s = setup({ mobile_feed: { clean: true } });
    const pending = s.ctx.findBackupStream(s.info, target, s.realFetch);
    s.ctx.StreamInfos.test = s.ctx.createStreamInfo('test', master('native'), '');
    assert.equal(await pending, null);
    s.info.LastSeenAt = Date.now() - 13000;
    assert.equal(s.ctx.directSessionIsActive(s.info), false);
});
test('search timeouts also bound a media fetch that ignores abort', async () => {
    const s = setup({ mobile_feed: { hang: true }, popout: { hang: true }, autoplay: { hang: true } });
    s.ctx.BackupSearchBudgetMs = 80; s.ctx.BackupRequestTimeoutMs = 20;
    const started = Date.now();
    assert.equal(await s.ctx.findBackupStream(s.info, target, s.realFetch), null);
    assert(Date.now() - started < 500);
});
test('the parser rejects unsafe hosts, encrypted, byte-range, delta and partial playlists', () => {
    const s = setup();
    for (const extra of ['#EXT-X-KEY:METHOD=AES-128,URI="key"\n', '#EXT-X-BYTERANGE:100\n',
        '#EXT-X-PART:URI="part.ts"\n', '#EXT-X-SKIP:SKIPPED-SEGMENTS=1\n']) {
        assert.equal(s.hls.parse(live(100) + extra, BASE).supported, false);
    }
    assert.equal(s.hls.parse(live(100).replace('main100.ts', 'https://evil.test/100.ts'), BASE).supported, false);
    assert.equal(s.hls.parse(live(100).replace('main100.ts', 'https://ttvnw.net.evil.test/100.ts'), BASE).supported, false);
});
test('the parser bounds sequences to exact JavaScript integers and refuses duplicate attributes', () => {
    const s = setup();
    assert.equal(s.hls.parse(live(Number.MAX_SAFE_INTEGER), BASE).supported, false);
    assert.throws(() => s.hls.attributes('URI="a",URI="b"'), /Duplicate/);
    assert.equal(s.hls.attributes('CODECS="avc1.4D402A,mp4a.40.2",RESOLUTION=1920x1080').CODECS, target.Codecs);
});

const CLEAN_TRIGGER = '#EXT-X-DATERANGE:ID="trigger-1791415742",CLASS="twitch-trigger",START-DATE="2026-10-07T23:29:02.062Z"\n';
test('a generic twitch-trigger on real-shaped live media is not an ad marker', () => {
    const s = setup();
    const text = live(3681, 'real', 8, '2026-10-07T23:29:02.062Z') + CLEAN_TRIGGER;
    const p = s.hls.parse(text, BASE);
    assert(p.supported); assert.equal(p.ads, false);
    assert.equal(p.segments.filter(segment => segment.liveSequence !== null).length, 8);
});
test('a clean backup with twitch-trigger metadata is accepted and replaces actual ad media', async () => {
    const s = setup({ mobile_feed: { clean: true } });
    const fetch = async (url, options) => {
        const response = await s.realFetch(url, options);
        return new URL(url).hostname === 'usher.ttvnw.net' ? response : new Response(await response.text() + CLEAN_TRIGGER);
    };
    s.ctx.StrictAdBlocking = true;
    const output = await s.ctx.processM3U8(BASE, AD, fetch);
    assert(!output.includes('ad.ts'));
    assert.equal(s.messages.at(-1).status, 'replaced');
    assert.equal(s.info.DirectProbeStatus.mobile_feed.state, 'clean');
});
test('actual ad attributes on a trigger still count as an ad', () => {
    const s = setup();
    assert(s.hls.parse(live(3681) + CLEAN_TRIGGER.replace('\n', ',X-TV-TWITCH-AD-POD-POSITION="0"\n'), BASE).ads);
});
test('current creative titles cannot pass as numbered live segments', async () => {
    for (const title of ['Amazon|creative', 'DCM|creative']) {
        const s = setup({ mobile_feed: { clean: true } });
        s.ctx.StrictAdBlocking = true;
        const primary = live(100, 'commercial', 1).replace(',live', ',' + title);
        assert.equal(s.hls.parse(primary, BASE).ads, true);
        const out = await s.ctx.processM3U8(BASE, primary, s.realFetch);
        assert(!out.includes('commercial100.ts'));
        assert(out.includes('mobile_feed100.ts'));
    }
});
test('Twitch ad source cues count even when the segment titles are empty', () => {
    const s = setup();
    const manifest = live(100, 'main', 1).replace(',live', ',');
    const cue = '#EXT-X-DATERANGE:ID="source-1",CLASS="twitch-stream-source",X-TV-TWITCH-STREAM-SOURCE="creative"\n';
    assert.equal(s.hls.parse(manifest + cue, BASE).ads, true);
    const maf = '#EXT-X-DATERANGE:ID="maf-1",CLASS="twitch-maf-ad"\n';
    assert.equal(s.hls.parse(manifest + maf + cue.replace('creative', 'live'), BASE).ads, false);
});
test('a marked playlist cannot publish its ad prefetch URLs through a clean backup', async () => {
    const s = setup({ mobile_feed: { clean: true, seq: 88 } });
    s.ctx.StrictAdBlocking = true;
    const primary = live(100) + '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"\n' +
        '#EXT-X-TWITCH-PREFETCH:commercial102.ts\n#EXT-X-TWITCH-PREFETCH:commercial103.ts\n';
    const out = await s.ctx.processM3U8(BASE, primary, s.realFetch);
    assert(!out.includes('commercial'));
    assert(out.includes('mobile_feed101.ts'));
    assert.equal(s.messages.at(-1).status, 'replaced');
});
const AD_RETURN = `#EXTM3U
#EXT-X-TARGETDURATION:2
#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="2026-12-07T00:00:00Z",DURATION=30
#EXT-X-DATERANGE:ID="ad-source",CLASS="twitch-stream-source",START-DATE="2026-12-07T00:00:00Z",X-TV-TWITCH-STREAM-SOURCE="creative"
#EXT-X-DATERANGE:ID="live-source",CLASS="twitch-stream-source",START-DATE="2026-12-07T00:00:30Z",X-TV-TWITCH-STREAM-SOURCE="live"
#EXT-X-PROGRAM-DATE-TIME:2026-12-07T00:00:28Z
#EXTINF:2,DCM|creative
commercial.ts
#EXT-X-DISCONTINUITY
#EXT-X-TWITCH-LIVE-SEQUENCE:101
#EXT-X-PROGRAM-DATE-TIME:2026-12-07T00:00:30Z
#EXTINF:2,live
returned101.ts
#EXT-X-PROGRAM-DATE-TIME:2026-12-07T00:00:32Z
#EXTINF:2,live
returned102.ts
#EXT-X-TWITCH-PREFETCH:commercial103.ts
`;
test('strict playback resumes on the verified live tail while the ad marker and ad segments are retained', async () => {
    const s = setup();
    s.ctx.StrictAdBlocking = true;
    s.ctx.StrictAdWaitLimitMs = 0;
    await s.ctx.processM3U8(BASE, live(100, 'main', 1) + '#EXT-X-TWITCH-PREFETCH:unverified101.ts\n', s.realFetch);
    const out = await s.ctx.processM3U8(BASE, AD_RETURN, s.realFetch);
    assert.match(out, /returned101\.ts/);
    assert.match(out, /returned102\.ts/);
    assert.doesNotMatch(out, /commercial|unverified101|stitched-ad|TWITCH-PREFETCH/);
    assert.equal(s.messages.at(-1).status, 'native');
});
test('a live marker does not release a pending ad or an unverified tail', async () => {
    const cases = [
        AD_RETURN.replace('DURATION=30', 'DURATION=31'),
        AD_RETURN.replace('DURATION=30', 'DURATION=30,X-TV-TWITCH-AD-POD-POSITION=0,X-TV-TWITCH-AD-POD-FILLED-DURATION=60'),
        AD_RETURN.replace('START-DATE="2026-12-07T00:00:30Z"', 'START-DATE="2026-12-06T23:59:00Z"'),
        AD_RETURN.replaceAll(',live\n', ',\n'),
        AD_RETURN + '#EXT-X-CUE-OUT:30\n'
    ];
    for (const manifest of cases) {
        const s = setup();
        s.ctx.StrictAdBlocking = true;
        s.ctx.StrictAdWaitLimitMs = 0;
        await assert.rejects(s.ctx.processM3U8(BASE, manifest, s.realFetch), /detected ad playlist withheld/);
    }
});
test('the worker routes Request and URL playlists through the same ad checks as strings', async () => {
    const s = setup(), calls = [];
    s.ctx.fetch = async (input, options) => {
        calls.push({ input, options });
        return new Response(AD);
    };
    let processed = 0;
    s.ctx.processM3U8 = async (url, text, fetch, options) => {
        assert.equal(url, BASE);
        assert.equal(text, AD);
        processed++;
        return live(20);
    };
    vm.runInContext(fn('hookWorkerFetch'), s.ctx);
    s.ctx.hookWorkerFetch();
    const request = new Request(BASE, { headers: { Accept: 'application/vnd.apple.mpegurl' } });
    assert.match(await (await s.ctx.fetch(request)).text(), /main20\.ts/);
    assert.equal(calls[0].input, request);
    assert.match(await (await s.ctx.fetch(new URL(BASE))).text(), /main20\.ts/);
    assert.equal(processed, 2);
    const segment = new Request(BASE.replace('main.m3u8', 'segment.ts'));
    assert.equal(await (await s.ctx.fetch(segment)).text(), AD);
    assert.equal(calls.at(-1).input, segment);
});
test('a fresh Twitch master replaces the previous live session for the same channel', async () => {
    const s = setup();
    const address = 'https://usher.ttvnw.net/api/channel/hls/test.m3u8';
    delete s.ctx.StreamInfos.test;
    let response = master('old');
    s.ctx.fetch = async input => new Response(String(input).startsWith(address) ? response : AD);
    vm.runInContext(['hookWorkerFetch', 'getServerTimeFromM3u8', 'replaceServerTimeInM3u8'].map(fn).join('\n'), s.ctx);
    s.ctx.hookWorkerFetch();
    assert.equal(await (await s.ctx.fetch(address + '?p=1')).text(), response);
    const old = s.ctx.StreamInfos.test;
    const oldUrl = old.ResolutionList[0].Url;

    response = master('new');
    assert.equal(await (await s.ctx.fetch(address + '?p=2')).text(), response);
    assert.notEqual(s.ctx.StreamInfos.test, old);
    assert.equal(s.ctx.StreamInfosByUrl[oldUrl], undefined);
    const current = s.ctx.StreamInfos.test;
    assert.equal(s.ctx.StreamInfosByUrl[current.ResolutionList[0].Url], current);

    assert.equal(await (await s.ctx.fetch(address + '?p=3')).text(), response);
    assert.equal(s.ctx.StreamInfos.test, current);
});
test('cancelling a Request stops the worker waiting on a clean playlist', async () => {
    const s = setup(), controller = new AbortController();
    s.ctx.StrictAdBlocking = true;
    s.ctx.fetch = async input => input instanceof Request ? new Response(AD) : s.realFetch(input);
    vm.runInContext(fn('hookWorkerFetch'), s.ctx);
    s.ctx.hookWorkerFetch();
    const rejection = assert.rejects(s.ctx.fetch(new Request(BASE, { signal: controller.signal })), { name: 'AbortError' });
    const timer = setTimeout(() => controller.abort(), 10);
    try { await rejection; } finally { clearTimeout(timer); }
});
test('autoplay is probed before slow source contexts exhaust the budget', async () => {
    const s = setup({ mobile_feed: { hang: true }, popout: { hang: true }, autoplay: { clean: true, variants: [{ res: '640x360', fps: 30 }] } });
    s.ctx.BackupSearchBudgetMs = 35; s.ctx.BackupRequestTimeoutMs = 25;
    const result = await s.ctx.findBackupStream(s.info, target, s.realFetch);
    assert.equal(result.type, 'autoplay');
    assert(s.info.DirectProbeStatus.mobile_feed.state.includes('failed'));
});
test('strict mode withholds detected ads until clean native content arrives', async () => {
    const s = setup();
    s.ctx.StrictAdBlocking = true; s.ctx.StrictAdPollMs = 1; s.ctx.StrictAdWaitLimitMs = 1000;
    let polls = 0;
    const fetch = (url, options) => url === BASE ? Promise.resolve(new Response(++polls < 2 ? AD : live(500) + CLEAN_TRIGGER)) : s.realFetch(url, options);
    const output = await s.ctx.processM3U8(BASE, AD, fetch);
    assert(!output.includes('ad.ts')); assert(output.includes('main500.ts'));
    assert(s.messages.some(message => message.status === 'waiting'));
    assert.equal(s.messages.at(-1).status, 'native');
});
test('backup search time counts toward the native refresh interval', async () => {
    for (const searchTime of [1200, 2200]) {
        const s = setup();
        const started = Date.now();
        let now = started, refreshedAt;
        s.ctx.StrictAdBlocking = true;
        s.ctx.Date = { now: () => now, parse: Date.parse };
        s.ctx.findBackupStream = async () => { now += searchTime; return null; };
        s.ctx.directWaitDelay = async delay => { now += delay; };
        const result = await s.ctx.processM3U8(BASE, AD, async url => {
            assert.equal(url, BASE);
            refreshedAt = now;
            return new Response(live(500));
        });
        assert.equal(refreshedAt - started, Math.max(s.ctx.StrictAdPollMs, searchTime));
        assert.match(result, /main500\.ts/);
        assert.doesNotMatch(result, /ad\.ts/);
    }
});
test('strict mode holds an advancing ad break past the wait limit and releases the same session', async () => {
    const s = setup();
    const start = Date.parse('2026-12-08T20:00:00Z');
    let now = start, polls = 0;
    s.ctx.StrictAdBlocking = true;
    s.ctx.Date = { now: () => now, parse: Date.parse };
    s.ctx.directWaitDelay = async ms => { now += ms; };
    const adPoll = () => `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n` +
        `#EXT-X-PROGRAM-DATE-TIME:${new Date(start + polls * 2000).toISOString()}\n#EXTINF:2,DCM|sample\ncreative.ts\n`;
    const fetch = async (url, options) => url !== BASE ? s.realFetch(url, options) :
        new Response(++polls < 50 ? adPoll() : live(500));

    const output = await s.ctx.processM3U8(BASE, adPoll(), fetch);
    assert(now - start > s.ctx.StrictAdWaitLimitMs);
    assert(s.messages.some(message => message.status === 'waiting' && message.adProgress));
    assert.equal(s.ctx.StreamInfos.test, s.info);
    assert(!output.includes('creative.ts'));
    assert(output.includes('main500.ts'));
});
test('strict mode rejects after its wait limit rather than returning the ad playlist', async () => {
    const s = setup();
    s.ctx.StrictAdBlocking = true; s.ctx.StrictAdPollMs = 1; s.ctx.StrictAdWaitLimitMs = 12;
    await assert.rejects(s.ctx.processM3U8(BASE, AD, s.realFetch), /detected ad playlist withheld/);
    assert.equal(s.messages.at(-1).status, 'waiting');
});
test('strict waiting respects navigation/request cancellation', async () => {
    const s = setup(), controller = new AbortController();
    s.ctx.StrictAdBlocking = true; s.ctx.StrictAdPollMs = 1000; s.ctx.StrictAdWaitLimitMs = 2000;
    const pending = s.ctx.processM3U8(BASE, AD, s.realFetch, { signal: controller.signal });
    const timer = setTimeout(() => controller.abort(), 15);
    await assert.rejects(pending, { name: 'AbortError' });
    clearTimeout(timer);
});
test('strict handling also withholds unsupported playlists with actual ad markers', async () => {
    const s = setup(); s.ctx.StrictAdBlocking = true; s.ctx.StrictAdPollMs = 1;
    const unsupported = AD + '#EXT-X-PART:URI="ad-part.ts"\n';
    const fetch = url => url === BASE ? Promise.resolve(new Response(live(1000))) : s.realFetch(url);
    const output = await s.ctx.processM3U8(BASE, unsupported, fetch);
    assert(!output.includes('ad.ts')); assert(s.messages.some(m => m.status === 'waiting'));
});
test('strict wait banner accurately describes withholding rather than native playback', () => {
    const s = bannerSetup();
    s.ctx.updateAdblockBanner({ status: 'waiting', hasAds: true, strict: true, probes: { popout: { state: 'backup-has-ads' } } });
    assert.match(s.notice().textContent, /Ads withheld.*waiting for clean/);
    assert.equal(s.ctx.directAdStatus.probes.popout.state, 'backup-has-ads');
});
function adHoldSetup(video = { currentTime: 0, readyState: 0 }) {
    const s = setup(), timers = new Map(), calls = [];
    let next = 0;
    const location = { hostname: 'www.twitch.tv', pathname: '/test' };
    Object.assign(s.ctx, { document: { location },
        adHoldRetryTimer: 0, adHoldRetryChannel: null, adHoldRetriedChannels: new Set(),
        directPlayback: { video: null, position: 0, advancedAt: -Infinity },
        getPlayerVideoElement: () => video, playerBufferState: {},
        doTwitchPlayerTask: (...args) => calls.push(args),
        setTimeout: handler => { timers.set(++next, handler); return next; }, clearTimeout: id => timers.delete(id) });
    vm.runInContext(['getDirectChannel', 'isDirectVideoPlaying', 'updateAdHoldRecovery'].map(fn).join('\n'), s.ctx);
    const fire = () => {
        const [[id, timeout]] = timers;
        timers.delete(id);
        timeout();
    };
    return { ...s, timers, calls, video, location, fire, next: () => next };
}
const startupWait = { channel: 'test', strict: true, startup: true, status: 'waiting', hasAds: true };
test('a stalled startup gets one player retry even after its original playlist request stops', () => {
    const s = adHoldSetup(), { timers, calls } = s;
    const waiting = startupWait;
    s.ctx.updateAdHoldRecovery(waiting);
    s.ctx.updateAdHoldRecovery({ ...waiting, status: 'searching' });
    s.ctx.updateAdHoldRecovery(waiting);
    assert.equal(timers.size, 1);
    const originalTimeout = s.next();
    s.ctx.updateAdHoldRecovery({ ...waiting, adProgress: true });
    assert.equal(timers.size, 1);
    assert(!timers.has(originalTimeout));
    s.ctx.updateAdHoldRecovery(waiting);
    assert.equal(s.next(), originalTimeout + 1);
    s.fire();
    assert.deepEqual(calls, [[false, true, 'ad-hold-recovery']]);
    s.ctx.updateAdHoldRecovery(waiting);
    assert.equal(timers.size, 0);
});
test('startup recovery cancels for playable media and ignores a tab that has moved on', () => {
    const s = adHoldSetup();
    s.ctx.updateAdHoldRecovery(startupWait);
    s.ctx.updateAdHoldRecovery({ ...startupWait, status: 'replaced' });
    assert.equal(s.timers.size, 0);
    s.ctx.updateAdHoldRecovery(startupWait);
    s.video.currentTime = 12;
    s.video.readyState = 1;
    s.fire();
    assert.deepEqual(s.calls, []);
    s.ctx.updateAdHoldRecovery(startupWait);
    s.location.pathname = '/other';
    s.fire();
    assert.deepEqual(s.calls, []);
});
test('a midstream ad hold recovers a disabled player after playlist polling stops', () => {
    const playButton = { disabled: false };
    const video = { currentTime: 161, readyState: 2, paused: true,
        closest: () => ({ querySelector: () => playButton }) };
    const s = adHoldSetup(video);
    const waiting = { ...startupWait, startup: false };

    s.ctx.updateAdHoldRecovery(waiting);
    assert.equal(s.timers.size, 0);
    s.ctx.playerBufferState.wasPlayingAtAdStart = true;
    s.ctx.updateAdHoldRecovery(waiting);
    s.fire();
    assert.equal(s.calls.length, 0);

    playButton.disabled = true;
    s.ctx.updateAdHoldRecovery(waiting);
    s.ctx.updateAdHoldRecovery({ ...waiting, channel: 'other', status: 'native', hasAds: false });
    s.fire();
    assert.deepEqual(s.calls, [[false, true, 'ad-hold-resume']]);
    s.ctx.updateAdHoldRecovery(waiting);
    assert.equal(s.timers.size, 0);

    video.paused = false;
    video.readyState = 3;
    s.ctx.updateAdHoldRecovery({ ...waiting, status: 'native', hasAds: false });
    s.ctx.updateAdHoldRecovery(waiting);
    assert.equal(s.timers.size, 1);
});
test('a midstream buffer dip does not restart playback or resume a user-paused player', () => {
    const playButton = { disabled: true };
    const video = { currentTime: 50, readyState: 4, paused: false,
        closest: () => ({ querySelector: () => playButton }) };
    const s = adHoldSetup(video);
    s.ctx.playerBufferState.wasPlayingAtAdStart = true;
    const waiting = { ...startupWait, startup: false };
    s.ctx.updateAdHoldRecovery(waiting);
    video.currentTime = 70;
    video.readyState = 1;
    s.fire();
    assert.deepEqual(s.calls, []);

    playButton.disabled = false;
    video.paused = true;
    s.ctx.updateAdHoldRecovery(waiting);
    s.fire();
    assert.deepEqual(s.calls, []);
});
test('midstream recovery keeps the same media player and access token', () => {
    const s = setup(), sources = [];
    Object.assign(s.ctx, {
        getPlayerAndState: () => ({ player: { isPaused: () => true, play: () => Promise.resolve() },
            state: { setSrc: options => sources.push({ ...options }) } }),
        playerBufferState: {}, document: {}, localStorage: { getItem: () => null }, localStorageHookFailed: false,
        iosSoftReload: false, postTwitchWorkerMessage: () => {}, setTimeout: () => 0
    });
    vm.runInContext(fn('doTwitchPlayerTask'), s.ctx);
    s.ctx.doTwitchPlayerTask(false, true, 'ad-hold-resume');
    assert.deepEqual(sources, [{ isNewMediaPlayerInstance: false, refreshAccessToken: false }]);
});
test('a worker error does not restart playing video or interrupt midroll buffering', () => {
    const s = adHoldSetup({ currentTime: 52, readyState: 4, paused: false }), sources = [];
    Object.assign(s.ctx, {
        getPlayerAndState: () => ({ player: { isPaused: () => false, getHTMLVideoElement: () => s.video },
            state: { setSrc: options => sources.push(options) } }),
        localStorage: { getItem: () => null }, localStorageHookFailed: false,
        iosSoftReload: false, postTwitchWorkerMessage: () => {}, setTimeout: () => 0
    });
    vm.runInContext(fn('doTwitchPlayerTask'), s.ctx);
    s.ctx.isDirectVideoPlaying(s.video);
    s.video.readyState = 2;
    s.video.currentTime += 0.25;
    s.ctx.doTwitchPlayerTask(false, true, 'early');
    assert.deepEqual(sources, []);

    s.ctx.playerBufferState.inAdBreak = true;
    s.ctx.directPlayback.advancedAt = -Infinity;
    s.video.readyState = 1;
    s.ctx.doTwitchPlayerTask(false, true, 'early');
    assert.deepEqual(sources, []);
});
test('relative media and map URLs resolve to the observed Twitch CDN', () => {
    const s = setup(), p = s.hls.parse(live(10, 'main', 1, null, 'init.mp4'), BASE);
    assert.equal(p.segments[0].uri, 'https://video-weaver.test.hls.ttvnw.net/live/main10.ts');
    assert(p.segments[0].map.endsWith('/live/init.mp4'));
});
test('overlaps keep published URLs and one clock across native/backup sources', () => {
    const s = setup(), w = new s.hls.LiveWindow();
    w.absorb(s.hls.parse(live(100, 'main', 2, '2026-10-02T17:00:00Z'), BASE), 'main'); w.advance();
    w.absorb(s.hls.parse(live(101, 'backup', 3, '2026-10-02T17:00:09Z'), BASE), 'mobile_feed'); w.advance();
    const out = w.render();
    assert(out.includes('main101.ts')); assert(!out.includes('backup101.ts')); assert(out.includes('backup102.ts'));
    assert(out.includes('2026-10-02T17:00:04.000Z')); assert(!out.includes('2026-10-02T17:00:09'));
    assert(out.includes('#EXT-X-DISCONTINUITY\n'));
});
test('a missed range advances to a fresh run rather than freezing or regressing to late segments', () => {
    const s = setup(), w = new s.hls.LiveWindow();
    w.absorb(s.hls.parse(live(10), BASE), 'main'); w.advance();
    w.absorb(s.hls.parse(live(13, 'backup'), BASE), 'popout'); assert(w.advance());
    assert(w.render().includes('#EXT-X-MEDIA-SEQUENCE:13\n'));
    assert(!w.render().includes('main10.ts'));
    w.absorb(s.hls.parse(live(12, 'late', 1), BASE), 'main'); assert.equal(w.advance(), false);
});
test('ad replacement preserves the target duration of the active live playlist', async () => {
    const s = setup({ popout: { clean: true, seq: 101 } });
    const native = live(100, 'main', 1).replace('#EXTINF:2,', '#EXTINF:2.1,');
    assert.match(await s.ctx.processM3U8(BASE, native, s.realFetch), /^#EXT-X-TARGETDURATION:2$/m);
    const replacement = await s.ctx.processM3U8(BASE, AD, s.realFetch);
    assert.match(replacement, /^#EXT-X-TARGETDURATION:2$/m);
    assert.match(replacement, /popout101\.ts/);
    assert.doesNotMatch(replacement, /ad\.ts/);
    const lane = s.info.DirectLanes[BASE].window;
    const tooLong = s.hls.parse(live(120, 'long', 1).replace('#EXTINF:2,', '#EXTINF:3,'), BASE);
    assert.equal(lane.acceptCleanBackup(tooLong, 'long'), false);
    assert.match(lane.render(), /^#EXT-X-TARGETDURATION:2$/m);
});
test('a public embed master is warmed and reused beyond the signed-in refresh interval', async () => {
    const s = setup({ mobile_feed: { clean: true }, 'embed-anonymous': { clean: true } });
    let now = Date.now();
    s.ctx.Date = { now: () => now, parse: Date.parse };
    const warmed = s.ctx.findBackupStream(s.info, target, s.realFetch);
    const pending = s.info.BackupMasterRequests['embed-anonymous'];
    assert(pending);
    await warmed;
    await pending;

    now += 121000;
    s.info.LastSeenAt = now;
    const backup = await s.ctx.probeBackupType(s.info, 'embed-anonymous', target, s.realFetch, now + 2200, s.info.AdBreakGeneration);
    assert.equal(backup.type, 'embed-anonymous');
    assert.equal(s.tokens.filter(type => type === 'embed-anonymous').length, 1);
});
test('ad-only preroll is replaced with actual clean broadcast segments', async () => {
    const s = setup({ mobile_feed: { clean: true, seq: 7977 } });
    const out = await s.ctx.processM3U8(BASE, AD, s.realFetch);
    assert(out.includes('#EXT-X-MEDIA-SEQUENCE:7977\n'));
    assert(out.includes('#EXT-X-TWITCH-LIVE-SEQUENCE:7977\n'));
    assert(!out.includes('ad.ts')); assert(!out.includes('stitched-ad'));
    assert(!s.messages.some(m => m.key === 'ReloadPlayer'));
    assert.equal(s.messages[0].status, 'searching');
    assert.equal(s.messages.at(-1).status, 'replaced');
    assert.equal(s.messages.at(-1).activeBackupPlayerType, 'mobile_feed');
    assert.equal(s.messages.at(-1).resolution, '1920x1080');
});
test('no suitable backup preserves original playback without empty segments or repeated stale windows', async () => {
    const s = setup();
    await s.ctx.processM3U8(BASE, live(100), s.realFetch);
    assert.equal(await s.ctx.processM3U8(BASE, AD, s.realFetch), AD);
    assert.equal(s.info.DirectLanes[BASE], undefined);
    assert.equal(s.ctx.AdSegmentCache.size, 0);
    assert.equal(s.messages.at(-1).status, 'fallback');
    assert.equal(s.messages.at(-1).activeBackupPlayerType, null);
    assert(!s.messages.some(m => ['ReloadPlayer', 'PauseResumePlayer'].includes(m.key)));
});

test('a first preroll bypasses stale negative background-probe cooldowns', async () => {
    const s = setup({ mobile_feed: { clean: true } });
    s.info.FailedBackupPlayerTypes.set('mobile_feed', Date.now());
    s.info.FailedBackupPlayerTypes.set('popout', Date.now());
    const out = await s.ctx.processM3U8(BASE, AD, s.realFetch);
    assert(!out.includes('ad.ts'));
    assert.equal(s.messages.at(-1).status, 'replaced');
});

test('unsupported ad playlists report native fallback and clean playlists clear that status', async () => {
    const s = setup();
    const unsupported = AD + '#EXT-X-PART:URI="ad-part.ts"\n';
    assert.equal(await s.ctx.processM3U8(BASE, unsupported, s.realFetch), unsupported);
    assert.equal(s.messages.at(-1).status, 'unsupported');
    assert.equal(s.messages.at(-1).hasAds, true);
    await s.ctx.processM3U8(BASE, live(200), s.realFetch);
    assert.equal(s.messages.at(-1).status, 'native');
    assert.equal(s.messages.at(-1).hasAds, false);
});

test('a late preroll search cannot overwrite newer native playback or status', async () => {
    const s = setup();
    let resolveBackup;
    s.ctx.findBackupStream = () => new Promise(resolve => { resolveBackup = resolve; });
    const old = s.ctx.processM3U8(BASE, AD, s.realFetch);
    const native = await s.ctx.processM3U8(BASE, live(400), s.realFetch);
    resolveBackup({ type: 'popout', variant: target, playlist: s.hls.parse(live(401, 'backup'), BASE) });
    assert.equal(await old, native);
    assert.equal(s.messages.at(-1).status, 'native');
});

function bannerSetup() {
    const s = setup(), callbacks = new Map(), handlers = new Map();
    let sequence = 0, now = Date.now(), video = null;
    s.ctx.directAdBannerTimer = null;
    s.ctx.directPlayback = { video: null, position: 0, advancedAt: -Infinity };
    function element() {
        return { isConnected: true, style: {}, dataset: {}, children: [], addEventListener() {}, setAttribute() {},
            appendChild(node) { this.children.push(node); node.parentNode = this; },
            querySelector(selector) {
                for (const child of this.children) {
                    if ('.' + child.className === selector) return child;
                    const match = child.querySelector(selector); if (match) return match;
                }
                return null;
            } };
    }
    const root = element();
    s.ctx.cachedPlayerRootDiv = root;
    s.ctx.document = { createElement: element, querySelector: selector => selector === '.video-player' ? root : null,
        addEventListener: (event, handler) => handlers.set(event, handler) };
    s.ctx.getPlayerVideoElement = () => video;
    s.ctx.hideTwitchAdOverlays = () => {};
    s.ctx.Date = { now: () => now };
    s.ctx.setTimeout = fn => { callbacks.set(++sequence, fn); return sequence; };
    s.ctx.clearTimeout = id => callbacks.delete(id);
    s.ctx.setInterval = () => 1;
    vm.runInContext(['directBannerIsHidden', 'applyDirectBannerVisibility', 'ensureDirectBannerControls', 'updateAdblockBanner',
        'isDirectVideoPlaying', 'startDirectBannerControls'].map(fn).join('\n'), s.ctx);
    return { ...s, callbacks, handlers, notice: () => root.querySelector('.tas-adblock-overlay'),
        setVideo: value => { video = value; }, advanceTime: ms => { now += ms; } };
}

test('banner distinguishes searching, actual playlist replacement, and native fallback', () => {
    const s = bannerSetup();
    s.ctx.updateAdblockBanner({ status: 'searching', hasAds: true });
    assert.match(s.notice().textContent, /checking replacement/);
    s.ctx.updateAdblockBanner({ status: 'fallback', hasAds: true });
    assert.match(s.notice().textContent, /no clean replacement; native playback/);
    s.ctx.updateAdblockBanner({ status: 'replaced', hasAds: true, activeBackupPlayerType: 'popout', resolution: '1920x1080', frameRate: 60 });
    assert.match(s.notice().textContent, /Ad playlist replaced \(popout\).*1920x1080/);
    assert(!s.notice().textContent.includes('Blocking ads'));
    assert.equal(s.callbacks.size, 1);
});

test('banner hides on native content and expires when playlist messages stop', () => {
    const s = bannerSetup();
    s.ctx.updateAdblockBanner({ status: 'replaced', hasAds: true });
    [...s.callbacks.values()][0]();
    assert.equal(s.notice().style.display, 'none');
    assert.equal(s.ctx.directAdStatus.playlist, 'stale');
    s.ctx.updateAdblockBanner({ status: 'native', hasAds: false });
    assert.equal(s.notice().style.display, 'none');
    assert.equal(s.notice().textContent, '');
    assert.equal(s.ctx.directAdStatus.playlist, 'native');
});
test('the strict waiting banner follows the video even without a new playlist status', () => {
    const s = bannerSetup();
    const video = { tagName: 'VIDEO', currentTime: 10, readyState: 4, paused: false };
    s.setVideo(video);
    s.ctx.startDirectBannerControls();
    s.ctx.updateAdblockBanner(startupWait);
    assert.equal(s.notice().style.display, 'none');
    assert.equal(s.ctx.directAdStatus.playlist, 'waiting');

    video.currentTime = 10.25;
    video.readyState = 2;
    s.handlers.get('timeupdate')({ target: video });
    assert.equal(s.notice().style.display, 'none');

    s.advanceTime(2000);
    s.handlers.get('waiting')({ target: video });
    assert.equal(s.notice().style.display, 'block');

    video.readyState = 4;
    s.handlers.get('playing')({ target: video });
    assert.equal(s.notice().style.display, 'none');
});

test('standalone video ads are suppressed independently of playlist status', () => {
    const s = setup(), listeners = new Map();
    function video(currentSrc, muted) {
        const style = new Map();
        return { tagName: 'VIDEO', currentSrc, muted, paused: false, dataset: {}, getAttribute: () => null,
            pause() { this.paused = true; },
            style: { getPropertyValue: key => style.get(key)?.value || '', getPropertyPriority: key => style.get(key)?.priority || '',
                setProperty: (key, value, priority) => style.set(key, { value, priority }), removeProperty: key => style.delete(key) } };
    }
    const primary = video('blob:https://www.twitch.tv/source', false);
    const ad = video('https://video.media-amazon.com/creative.mp4', true);
    const sda = { style: video('', true).style };
    const videos = [primary];
    ad.style.setProperty('display', 'block');
    Object.assign(s.ctx, { cachedPlayerRootDiv: null, playerForMonitoringBuffering: null, loggedSdaHide: false,
        document: { querySelector: () => null, querySelectorAll: () => [sda], getElementsByTagName: () => videos,
            location: { href: 'https://www.twitch.tv/test' }, addEventListener: (name, handler) => listeners.set(name, handler) },
        setInterval: () => 1 });
    vm.runInContext(['hideTwitchAdOverlays', 'startDirectBannerControls'].map(fn).join('\n'), s.ctx);
    s.ctx.startDirectBannerControls();
    assert.equal(sda.style.getPropertyValue('display'), 'none');
    videos.push(ad);
    listeners.get('play')?.({ target: ad });
    assert.equal(ad.style.getPropertyValue('display'), 'none');
    assert(ad.paused && ad.muted && ad.dataset.tasAdHidden);
    assert.equal(primary.paused, false);
    assert.equal(primary.style.getPropertyValue('display'), '');

    ad.srcObject = {};
    listeners.get('loadstart')?.({ target: ad });
    assert.equal(ad.style.getPropertyValue('display'), 'block');
    assert.equal(ad.muted, true);
    assert.equal(ad.dataset.tasAdHidden, undefined);
});

test('client-ad hook is rechecked after success and recovers when the manager resets', () => {
    const s = setup(), callbacks = []; let enabled = false, calls = 0;
    s.ctx.declineBrowserClientAds = () => { calls++; enabled = true; return true; };
    s.ctx.setTimeout = (fn, ms) => { callbacks.push({ fn, ms }); return callbacks.length; };
    vm.runInContext(fn('startBrowserClientAdBlock'), s.ctx);
    s.ctx.startBrowserClientAdBlock();
    assert.equal(s.ctx.directAdStatus.clientAdGate, 'declined');
    assert.equal(callbacks[0].ms, 5000);
    enabled = false;
    callbacks[0].fn();
    assert.equal(enabled, true); assert.equal(calls, 2);
});
test('return to native playback keeps forward numbering and requires no player reset', async () => {
    const s = setup({ mobile_feed: { clean: true, seq: 102 } });
    await s.ctx.processM3U8(BASE, live(100), s.realFetch);
    await s.ctx.processM3U8(BASE, AD, s.realFetch);
    const out = await s.ctx.processM3U8(BASE, live(115, 'native', 4), s.realFetch);
    assert(out.includes('native118.ts'));
    assert(!out.includes('ad.ts'));
    assert(!s.messages.some(m => ['ReloadPlayer', 'PauseResumePlayer'].includes(m.key)));
});
test('initialization maps and source discontinuities survive reconstruction', () => {
    const s = setup(), w = new s.hls.LiveWindow();
    w.acceptCleanBackup(s.hls.parse(live(80, 'clean', 1, null, 'clean-init.mp4'), BASE), 'mobile_feed');
    w.acceptCleanBackup(s.hls.parse(live(81, 'next', 1, null, 'next-init.mp4'), BASE), 'popout');
    const rendered = s.hls.parse(w.render(), BASE);
    assert(rendered.supported); assert.equal(rendered.version, 6);
    assert(rendered.segments[1].map.endsWith('next-init.mp4'));
    assert(rendered.segments[1].discontinuity);
});
test('already-announced prefetch URLs remain frozen across source switches', () => {
    const s = setup(), w = new s.hls.LiveWindow();
    w.absorb(s.hls.parse(live(100, 'main', 1) + '#EXT-X-TWITCH-PREFETCH:main101.ts\n#EXT-X-TWITCH-PREFETCH:main102.ts\n', BASE), 'main');
    w.advance(); w.render();
    w.acceptCleanBackup(s.hls.parse(live(101, 'backup', 2), BASE), 'popout');
    const out = w.render();
    assert(out.includes('main101.ts')); assert(out.includes('main102.ts')); assert(!out.includes('backup101.ts'));
});
test('quality lanes share broadcast numbering rather than unrelated counters', () => {
    const s = setup(), high = new s.hls.LiveWindow(), low = new s.hls.LiveWindow();
    high.acceptCleanBackup(s.hls.parse(live(90, 'high', 15), BASE), 'popout');
    low.acceptCleanBackup(s.hls.parse(live(94, 'low', 15), BASE), 'popout');
    const a = s.hls.parse(high.render(), BASE), b = s.hls.parse(low.render(), BASE);
    assert.equal(a.mediaSequence + 10, b.mediaSequence + 6);
});
test('a long session remains bounded and never regresses sequence numbers', () => {
    const s = setup(), w = new s.hls.LiveWindow();
    for (let i = 0; i < 5000; i++) { w.absorb(s.hls.parse(live(i, 'main', 1), BASE), 'main'); w.advance(); }
    const rendered = w.render(2, true);
    assert(rendered.includes('#EXT-X-MEDIA-SEQUENCE:4985\n'));
    assert(w.window.length <= 60); assert(w.seconds <= 30);
    w.absorb(s.hls.parse(live(1, 'late', 10), BASE), 'main'); assert.equal(w.advance(), false);
    assert.equal(w.render(2, true), rendered);
});
test('warmup polls every two seconds while observed and stops after session replacement', async () => {
    const s = setup({ mobile_feed: { clean: true } }), scheduled = [];
    s.ctx.setTimeout = (callback, delay) => { scheduled.push({ callback, delay }); return scheduled.length; };
    s.ctx.clearTimeout = () => {};
    vm.runInContext(fn('watchDirectBackup'), s.ctx);
    s.ctx.watchDirectBackup(s.info, target, s.realFetch);
    assert.equal(scheduled[0].delay, 0);
    await scheduled.shift().callback();
    const next = scheduled.find(item => item.delay === 2000);
    assert(next); assert.equal(Object.keys(s.info.DirectSnapshots).length, 1);
    s.ctx.StreamInfos.test = {};
    const count = scheduled.length;
    await next.callback();
    assert.equal(scheduled.length, count);
});
test('browser ad manager uses its existing decline path without fabricating fetch responses', () => {
    const s = setup(), calls = [];
    function Manager() {}
    Manager.startProcessingRequests = () => {};
    Manager.decline = (reason, options) => { calls.push({ reason, options }); Manager.declineReason = reason; };
    const req = () => ({ Manager });
    req.m = { target: function() { const startProcessingRequests = 1, declineReason = 1; } };
    let captures = 0;
    s.ctx.webpackChunkapp = { push: entry => { captures++; entry[2](req); } };
    vm.runInContext(fn('declineBrowserClientAds'), s.ctx);
    assert.equal(s.ctx.declineBrowserClientAds(), true);
    assert.equal(calls[0].reason, 'player_size'); assert.equal(calls[0].options.sendEvent, false);
    assert.equal(s.ctx.declineBrowserClientAds(), true); assert.equal(calls.length, 1);
    assert.equal(captures, 1);
    Manager.declineReason = null;
    assert.equal(s.ctx.declineBrowserClientAds(), true); assert.equal(calls.length, 2);
    assert.equal(captures, 1);
});
test('client-ad lookup fails safely when the browser module is unavailable', () => {
    const s = setup(); vm.runInContext(fn('declineBrowserClientAds'), s.ctx);
    assert.equal(s.ctx.declineBrowserClientAds(), false);
});
test('actual generated worker initializes the direct-session model and loads Twitch code', async () => {
    const s = setup(); let blob;
    s.ctx.URL = class extends URL { static createObjectURL(b) { blob = b; return 'blob:https://www.twitch.tv/injected'; } static revokeObjectURL() {} };
    s.ctx.Worker = class { addEventListener() {} postMessage() {} };
    s.ctx.XMLHttpRequest = class { open() {} overrideMimeType() {} send() { this.responseText = 'globalThis.originalWorkerLoaded = true;'; } };
    s.ctx.getWorkersForReinsert = () => []; s.ctx.getCleanWorker = w => w; s.ctx.reinsertWorkers = w => w;
    s.ctx.isValidWorker = () => true; s.ctx.twitchWorkers = [];
    vm.runInContext(['getAccessToken', 'gqlRequest', 'getWasmWorkerJs',
        'getServerTimeFromM3u8', 'replaceServerTimeInM3u8', 'pruneStreamInfos', 'hookWorkerFetch', 'maskAsNative']
        .map(fn).join('\n') + '\nlet injectedBlobUrl = null; let originalRevokeObjectURL = null;\n' + fn('hookWindowWorker') +
        '\nhookWindowWorker(); new window.Worker("blob:https://www.twitch.tv/original");', s.ctx);
    const workerSource = await blob.text(); new vm.Script(workerSource);
    const worker = setup(); worker.ctx.XMLHttpRequest = s.ctx.XMLHttpRequest; worker.ctx.fetch = async () => new Response(live(100));
    worker.ctx.addEventListener = () => {}; worker.ctx.setInterval = () => 1;
    // Avoid predeclaring DirectHls in the same scope as the generated blob.
    const fresh = vm.createContext({ ...worker.ctx }); fresh.self = fresh; fresh.window = fresh;
    vm.runInContext(workerSource, fresh);
    assert.equal(fresh.originalWorkerLoaded, true);
    assert.equal(typeof fresh.directSessionIsActive, 'function');
    assert(!/\b(?:const|let|var)\s+BLANK_MP4/.test(workerSource));
    assert(!/function\s+stripAdSegments\(/.test(workerSource));
});
test('the complete userscript starts in a browser-like page with no deleted-helper references', () => {
    const s = setup();
    const storage = new Map();
    s.ctx.localStorage = { getItem: k => storage.get(k) ?? null, setItem: (k,v) => storage.set(k,v), removeItem: k => storage.delete(k) };
    s.ctx.document = { location: { hostname: 'www.twitch.tv', pathname: '/test' }, readyState: 'loading', addEventListener() {} };
    s.ctx.frameElement = null;
    s.ctx.XMLHttpRequest = class { open() {} };
    s.ctx.Worker = class Worker {};
    s.ctx.URL = class extends URL { static createObjectURL() { return 'blob:https://www.twitch.tv/test'; } static revokeObjectURL() {} };
    s.ctx.fetch = async () => new Response('{}');
    s.ctx.addEventListener = () => {};
    s.ctx.setTimeout = () => 1;
    s.ctx.setInterval = () => 1;
    vm.runInContext(source, s.ctx);
    assert.equal(s.ctx.twitchAdSolutionsVersion, 95);
    assert.equal(typeof s.ctx.reloadTwitchPlayer, 'function');
    const installedFetch = s.ctx.fetch;
    vm.runInContext(source, s.ctx);
    assert.equal(s.ctx.fetch, installedFetch);
});

function audioSetup({ savedMute = '{"default":false}', volume = '0.5', playerAvailable = true,
    rejectAudio = false, storageUnavailable = false, script = source } = {}) {
    const s = setup(), handlers = new Map(), intervals = new Map(), timeouts = new Map(), calls = [];
    let id = 0;
    const storage = new Map([['video-muted', savedMute], ['volume', volume]]);
    const add = (event, callback) => {
        if (!handlers.has(event)) handlers.set(event, new Set());
        handlers.get(event).add(callback);
    };
    const remove = (event, callback) => handlers.get(event)?.delete(callback);
    const video = { dataset: {}, muted: true, paused: false, ended: false, readyState: 4,
        volume: Number(volume ?? 1), play() {
            calls.push(this.muted ? 'play-muted' : 'play-audio');
            return rejectAudio && !this.muted ? Promise.reject(new Error('NotAllowedError')) : Promise.resolve();
        } };
    const player = { getHTMLVideoElement: () => video,
        setMuted: value => { calls.push(['setMuted', value]); video.muted = value; } };
    s.ctx.localStorage = {
        getItem: key => { if (storageUnavailable) throw new Error('Storage disabled'); return storage.get(key) ?? null; },
        setItem: (key, value) => storage.set(key, String(value)), removeItem: key => storage.delete(key)
    };
    s.ctx.document = { location: { hostname: 'www.twitch.tv', pathname: '/test' }, readyState: 'loading',
        addEventListener: add, removeEventListener: remove,
        querySelector: selector => selector.startsWith('.video-player video') ? video : null };
    s.ctx.frameElement = null;
    s.ctx.XMLHttpRequest = class { open() {} };
    s.ctx.Worker = class Worker {};
    s.ctx.URL = class extends URL { static createObjectURL() { return 'blob:https://www.twitch.tv/test'; } static revokeObjectURL() {} };
    s.ctx.fetch = async () => new Response('{}');
    s.ctx.addEventListener = add; s.ctx.removeEventListener = remove;
    s.ctx.setInterval = (callback, delay) => { intervals.set(++id, { callback, delay }); return id; };
    s.ctx.clearInterval = key => intervals.delete(key);
    s.ctx.setTimeout = (callback, delay) => { timeouts.set(++id, { callback, delay }); return id; };
    s.ctx.clearTimeout = key => timeouts.delete(key);
    // Execute actual page startup, but avoid depending on Twitch's React internals in this fixture.
    const playerLookup = '    function getPlayerAndState() {';
    const lookupStart = script.indexOf(playerLookup);
    if (lookupStart >= 0) script = script.slice(0, lookupStart) +
        '    function getPlayerAndState() { return globalThis.testPlayerState; }' +
        script.slice(lookupStart + fn('getPlayerAndState').length);
    s.ctx.testPlayerState = playerAvailable ? { player } : null;
    vm.runInContext(script, s.ctx);
    return { ...s, storage, video, calls, intervals, timeouts,
        emit: async (event, props = {}) => {
            for (const callback of [...(handlers.get(event) || [])]) await callback({ target: video, ...props });
        },
        poll: async () => {
            for (const { callback, delay } of [...intervals.values()]) if (delay === 500) await callback();
        },
        pending: () => [...(handlers.get('playing') || [])].filter(callback => callback.name === 'restore').length };
}

test('page refresh restores saved audible playback after Twitch starts muted', async () => {
    const s = audioSetup();
    // Twitch can persist its autoplay mute after the document-start snapshot.
    s.storage.set('video-muted', '{"default":true}');
    await s.emit('playing');
    assert.equal(s.video.muted, false);
    assert.equal(s.storage.get('video-muted'), '{"default":false}');
    assert.deepEqual(s.calls, [['setMuted', false], 'play-audio']);
    assert.equal(s.pending(), 0);
    assert(![...s.intervals.values()].some(timer => timer.delay === 500));
    s.video.muted = true;
    await s.emit('playing'); await s.poll();
    assert.equal(s.video.muted, true); // Later manual mutes are never undone.
});

test('startup audio restoration waits for playable media and handles late player mounting', async () => {
    const s = audioSetup({ playerAvailable: false });
    s.video.paused = true; await s.emit('playing');
    assert.equal(s.video.muted, true);
    s.video.paused = false; s.video.readyState = 1; await s.poll();
    assert.equal(s.video.muted, true);
    s.video.readyState = 4; await s.poll();
    assert.equal(s.video.muted, false);
    assert.deepEqual(s.calls, ['play-audio']);
});

test('saved mute, zero volume, missing/invalid preferences and unavailable storage stay untouched', async () => {
    for (const options of [{ savedMute: '{"default":true}' }, { volume: '0' }, { volume: '0.0' },
        { savedMute: null }, { savedMute: 'bad-json' }, { storageUnavailable: true }]) {
        const s = audioSetup(options); await s.emit('playing'); await s.poll();
        assert.equal(s.video.muted, true);
        assert.deepEqual(s.calls, []);
    }
    const s = audioSetup(); s.video.volume = 0;
    await s.emit('playing'); assert.equal(s.video.muted, true);
});

test('trusted mute controls cancel startup recovery while synthetic events do not', async () => {
    for (const event of ['pointerdown', 'keydown']) {
        const s = audioSetup(); await s.emit(event, { isTrusted: true });
        await s.emit('playing'); await s.poll();
        assert.equal(s.video.muted, true);
        assert.deepEqual(s.calls, []);
    }
    const s = audioSetup(); await s.emit('pointerdown', { isTrusted: false });
    await s.emit('playing'); assert.equal(s.video.muted, false);
});

test('browser denial resumes muted playback once without a retry loop', async () => {
    const s = audioSetup({ rejectAudio: true }); await s.emit('playing');
    assert.equal(s.video.muted, true);
    assert.deepEqual(s.calls, [['setMuted', false], 'play-audio', ['setMuted', true], 'play-muted']);
    await s.emit('playing'); await s.poll();
    assert.equal(s.calls.length, 4);
});

test('manual input during an autoplay rejection prevents delayed audio changes', async () => {
    const s = audioSetup(); let reject;
    s.video.play = () => new Promise((resolve, fail) => { reject = fail; });
    const restoring = s.emit('playing');
    await s.emit('keydown', { isTrusted: true });
    s.video.muted = false;
    reject(new Error('NotAllowedError')); await restoring;
    assert.equal(s.video.muted, false);
    assert.deepEqual(s.calls, [['setMuted', false]]);
});

test('startup recovery targets the player-owned video and skips marked ad elements', async () => {
    const s = audioSetup();
    const ad = { ...s.video, muted: true };
    s.ctx.document.querySelector = () => ad;
    await s.emit('playing');
    assert.equal(s.video.muted, false);
    assert.equal(ad.muted, true);
    const fallback = audioSetup({ playerAvailable: false });
    fallback.video.dataset.tasAdHidden = '1';
    await fallback.emit('playing');
    assert.equal(fallback.video.muted, true);
    assert.deepEqual(fallback.calls, []);
});

test('startup recovery expires and stops on navigation or pagehide', async () => {
    for (const reason of ['timeout', 'navigation', 'pagehide']) {
        const s = audioSetup();
        if (reason === 'timeout') [...s.timeouts.values()].find(timer => timer.delay === 105000).callback();
        if (reason === 'navigation') s.ctx.document.location.pathname = '/different';
        if (reason === 'pagehide') await s.emit('pagehide');
        await s.emit('playing'); await s.poll();
        assert.equal(s.video.muted, true);
        assert.deepEqual(s.calls, []);
        assert.equal(s.pending(), 0);
    }
});

test('an aged warm playlist cannot suppress a fresh foreground media request', async () => {
    const s = setup({ mobile_feed: { clean: true, seq: 120 } });
    const actualKey = s.ctx.backupQualityKey(target);
    s.info.DirectSnapshots[actualKey] = { observed: Date.now() - 3000,
        backup: { type: 'mobile_feed', variant: target, playlist: s.hls.parse(live(100, 'stale', 14), BASE) } };
    const output = await s.ctx.processM3U8(BASE, AD, s.realFetch);
    assert(s.requests.some(url => url.includes('/mobile_feed/')));
    assert(output.includes('mobile_feed120.ts'));
    assert(!output.includes('stale100.ts'));
});
test('a recent warm playlist without a newer segment still refreshes media', async () => {
    const s = setup({ mobile_feed: { clean: true, seq: 120 } });
    await s.ctx.processM3U8(BASE, live(100, 'main', 14), s.realFetch);
    const key = s.ctx.backupQualityKey(target);
    s.info.DirectSnapshots[key] = { observed: Date.now(),
        backup: { type: 'mobile_feed', variant: target, playlist: s.hls.parse(live(100, 'old', 14), BASE) } };
    const output = await s.ctx.processM3U8(BASE, AD, s.realFetch);
    assert(output.includes('mobile_feed120.ts'));
    assert(s.requests.some(url => url.includes('/mobile_feed/')));
});
test('fresh advancing warm media avoids a redundant foreground search', async () => {
    const s = setup();
    await s.ctx.processM3U8(BASE, live(106, 'main', 14), s.realFetch);
    const key = s.ctx.backupQualityKey(target);
    s.info.DirectSnapshots[key] = { observed: Date.now() - 1400,
        backup: { type: 'popout', variant: target, playlist: s.hls.parse(live(120, 'warm', 14), BASE) } };
    const output = await s.ctx.processM3U8(BASE, AD, s.realFetch);
    assert(output.includes('warm120.ts'));
    assert.equal(s.requests.length, 0);
    assert(!s.messages.some(message => message.status === 'searching'));
});
test('refreshing an active clean replacement preserves its status while the probe is pending', async () => {
    const s = setup({ popout: { clean: true } });
    await s.ctx.processM3U8(BASE, AD, s.realFetch);
    assert.equal(s.messages.at(-1).status, 'replaced');
    let resolveBackup;
    s.info.DirectSnapshots = {};
    s.ctx.findBackupStream = () => new Promise(resolve => { resolveBackup = resolve; });
    const next = s.ctx.processM3U8(BASE, AD, s.realFetch);
    assert.equal(s.messages.at(-1).status, 'replaced');
    resolveBackup({ type: 'popout', variant: target, playlist: s.hls.parse(live(114, 'next'), BASE) });
    assert.match(await next, /next114\.ts/);
    assert.equal(s.messages.at(-1).status, 'replaced');
});
test('an ad break checks for Source quality before committing a warmed lower-resolution feed', async () => {
    const s = setup({ mobile_feed: { clean: true, variants: [{ res: '640x360', fps: 30 }] }, popout: { clean: true } });
    const key = s.ctx.backupQualityKey(target);
    const lower = { ...target, Area: 640 * 360, Resolution: '640x360', FrameRate: 30 };
    const warm = { type: 'mobile_feed', variant: lower, playlist: s.hls.parse(live(100, 'low'), BASE) };
    s.info.DirectSnapshots[key] = { observed: Date.now(), backup: warm };
    s.info.BackupPlaybackByQuality[key] = { activeType: 'mobile_feed', lastResult: warm, resultAt: Date.now() };
    const result = await s.ctx.processM3U8(BASE, AD, s.realFetch);
    assert(result.includes('popout100.ts'));
    assert(!result.includes('low100.ts'));
    assert.equal(s.messages.at(-1).resolution, target.Resolution);
});
test('an ad break can prioritize Source in an already running warm probe', async () => {
    const s = setup({ mobile_feed: { clean: true, variants: [{ res: '640x360', fps: 30 }] }, popout: { clean: true } });
    s.info.BackupPlaybackByQuality[s.ctx.backupQualityKey(target)] = { activeType: 'mobile_feed' };
    const originalToken = s.ctx.getAccessToken;
    let continueMobile;
    s.ctx.getAccessToken = async (login, type) => {
        if (type === 'mobile_feed') await new Promise(resolve => { continueMobile = resolve; });
        return originalToken(login, type);
    };
    const warm = s.ctx.findBackupStream(s.info, target, s.realFetch);
    const ad = s.ctx.processM3U8(BASE, AD, s.realFetch);
    continueMobile();
    assert.equal((await warm).type, 'popout');
    assert.match(await ad, /popout100\.ts/);
});
test('backup media bypasses HTTP caches while retaining request cancellation', async () => {
    const s = setup(); let options;
    const abort = new AbortController();
    await s.ctx.fetchBackupText(async (url, init) => { options = init; return new Response('live'); }, BASE, 100,
        { signal: abort.signal, credentials: 'omit', cache: 'force-cache' });
    assert.equal(options.cache, 'no-store');
    assert.equal(options.credentials, 'omit');
    assert(options.signal instanceof AbortSignal);
});
function latencySetup() {
    let time = 1000, channel = 'test', enabled = true;
    const status = { channel, updatedAt: time, playlist: 'replaced' };
    const handlers = new Map();
    let ranges = [[0, 17]];
    const video = { currentTime: 10, readyState: 4, playbackRate: 1, paused: false, seeking: false, ended: false,
        buffered: { get length() { return ranges.length; }, start: i => ranges[i][0], end: i => ranges[i][1] },
        addEventListener: (event, fn) => handlers.set(event, fn), removeEventListener: event => handlers.delete(event) };
    const ctx = vm.createContext({ Date, Math, Number });
    vm.runInContext(fn('createDirectLatencyController'), ctx);
    let selectedVideo = video;
    const controller = ctx.createDirectLatencyController({ getVideo: () => selectedVideo, getStatus: () => status,
        getChannel: () => channel, enabled: () => enabled, now: () => time });
    return { controller, video, status, handlers, ranges: value => { ranges = value; },
        time: value => { time = value; }, channel: value => { channel = value; }, enabled: value => { enabled = value; },
        selectedVideo: value => { selectedVideo = value; } };
}
test('catch-up consumes excess buffered video gradually and keeps a playable reserve', () => {
    const s = latencySetup(); s.controller.tick();
    assert.equal(s.video.playbackRate, 1.08);
    assert.equal(s.video.currentTime, 10); // No seek or skipped video.
    s.ranges([[0, 14]]); s.controller.tick(); assert.equal(s.video.playbackRate, 1.05);
    s.ranges([[0, 12]]); s.controller.tick(); assert.equal(s.video.playbackRate, 1);
    assert.equal(s.status.catchUp.bufferedAheadSeconds, 2);
});
test('catch-up stops immediately on a stall or user pause and respects low readyState', () => {
    const s = latencySetup(); s.controller.tick();
    s.handlers.get('waiting')(); assert.equal(s.video.playbackRate, 1);
    s.time(7000); s.status.updatedAt = 7000; s.video.readyState = 2;
    s.controller.tick(); assert.equal(s.video.playbackRate, 1);
    s.video.readyState = 4; s.controller.tick(); assert.equal(s.video.playbackRate, 1.08);
    s.video.paused = true; s.handlers.get('pause')(); s.controller.tick();
    assert.equal(s.video.playbackRate, 1); assert.equal(s.video.paused, true);
});
test('catch-up yields to other speed controls and leaves manual speed intact on navigation', () => {
    const s = latencySetup(); s.controller.tick(); s.video.playbackRate = 1.5; s.controller.tick();
    assert.equal(s.video.playbackRate, 1.5);
    s.video.playbackRate = 1; s.time(2000); s.status.updatedAt = 2000; s.controller.tick();
    assert.equal(s.video.playbackRate, 1);
    s.video.playbackRate = 1.5; s.channel('different'); s.controller.tick();
    assert.equal(s.video.playbackRate, 1.5);
});
test('catch-up ignores disjoint future ranges, stale status, and explicit opt-out', () => {
    const s = latencySetup(); s.ranges([[0, 12], [40, 50]]); s.controller.tick();
    assert.equal(s.video.playbackRate, 1);
    s.ranges([[0, 17]]); s.time(10000); s.controller.tick(); assert.equal(s.video.playbackRate, 1);
    s.status.updatedAt = 10000; s.enabled(false); s.controller.tick(); assert.equal(s.video.playbackRate, 1);
});
test('catch-up expires after returning to native and restores a replaced video element', () => {
    const s = latencySetup(); s.controller.tick(); s.status.playlist = 'native';
    s.time(3000); s.status.updatedAt = 3000; s.controller.tick(); assert.equal(s.video.playbackRate, 1.08);
    s.selectedVideo(null); s.controller.tick(); assert.equal(s.video.playbackRate, 1);
    s.selectedVideo(s.video); s.time(50000); s.status.updatedAt = 50000; s.controller.tick();
    assert.equal(s.video.playbackRate, 1);
});
