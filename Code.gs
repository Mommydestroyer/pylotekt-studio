/**
 * Pylotekt Studio: lädt Videos auf YouTube hoch (youtube.json) und setzt dort
 * Titelbild, Untertitel und ersten Kommentar (auftraege.json).
 * Holt außerdem Kommentare von YouTube, TikTok und Instagram für die Autopilot-Seite und verschickt Antworten,
 * die Konstantin dort geschrieben hat. Dafür steht ein Buffer-Schlüssel in den Skripteigenschaften (BUFFER_KEY), nie hier im Code.
 * Läuft stündlich im Google-Konto von Pylotekt. Die Aufträge schreibt Claude in das Repo unten.
 * Einmal nötig: appsscript.json ersetzen (Projekteinstellungen, Manifestdatei anzeigen), dann „einrichten“ ausführen.
 */
const QUELLE = 'https://raw.githubusercontent.com/Mommydestroyer/pylotekt-studio/main/';
const STUECK = 16 * 1024 * 1024; // Vielfaches von 256 KB, höchstens 50 MB

function einrichten() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('studio').timeBased().everyHours(1).create();
  studio();
}

function studio() {
  const sperre = LockService.getScriptLock();
  if (!sperre.tryLock(1000)) return; // es läuft schon einer
  const fehler = [];
  [hochladen, ausstatten].forEach(f => { try { f(); } catch (e) { fehler.push(e.message); } });
  try { briefkasten(fehler.slice()); } catch (e) { fehler.push('Kommentare: ' + e.message); }
  if (fehler.length) throw new Error(fehler.join(' | ')); // Google schickt dann eine Mail
}

/** Lädt höchstens ein Video je Lauf hoch: [{id, wann, video, groesse, titel, text}]. Privat mit Termin, YouTube schaltet es dann selbst frei. */
function hochladen() {
  const speicher = PropertiesService.getScriptProperties();
  const p = JSON.parse(holen('youtube.json').getDataAsString()).find(x => !['fertig', '3'].includes(speicher.getProperty('yt:' + x.id)));
  if (!p) return;
  const key = 'yt:' + p.id, sitzung = 'sitzung:' + p.id;
  try {
    const { videos } = kanalVideos();
    if (videos.some(v => v.snippet.title.trim() === p.titel.trim())) { // ist schon da, nie doppelt hochladen
      speicher.setProperty(key, 'fertig'); speicher.deleteProperty(sitzung); return;
    }
    const zeit = new Date(p.wann).getTime(), spaet = zeit < Date.now() + 9e5;
    if (!(zeit > Date.now() - 864e5)) throw new Error('Termin ist über einen Tag alt');
    let ziel = speicher.getProperty(sitzung), ab = 0;
    if (ziel) { // unterbrochener Upload: fragen, wie weit er war
      const r = senden(ziel, null, `bytes */${p.groesse}`), c = r.getResponseCode();
      if (c === 200 || c === 201) return abschliessen(r);
      if (c === 308) ab = weiter(r); else { ziel = null; speicher.deleteProperty(sitzung); }
    }
    if (!ziel) {
      const r = UrlFetchApp.fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
        method: 'post', contentType: 'application/json', muteHttpExceptions: true,
        headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'X-Upload-Content-Type': 'video/mp4', 'X-Upload-Content-Length': String(p.groesse) },
        payload: JSON.stringify({
          snippet: { title: p.titel, description: p.text, categoryId: '28', defaultLanguage: 'de', defaultAudioLanguage: 'de' },
          status: Object.assign({ selfDeclaredMadeForKids: false, containsSyntheticMedia: false },
            spaet ? { privacyStatus: 'public' } : { privacyStatus: 'private', publishAt: new Date(zeit).toISOString() }) }) });
      const h = r.getHeaders();
      ziel = h.Location || h.location;
      if (r.getResponseCode() !== 200 || !ziel) throw new Error('YouTube ' + r.getResponseCode() + ' ' + r.getContentText().slice(0, 200));
      speicher.setProperty(sitzung, ziel);
    }
    const start = Date.now();
    while (ab < p.groesse) {
      if (Date.now() - start > 24e4) return; // Google erlaubt 6 Minuten, nächste Stunde weiter
      const bis = Math.min(ab + STUECK, p.groesse) - 1;
      const teil = UrlFetchApp.fetch(p.video, { headers: { Range: `bytes=${ab}-${bis}` }, muteHttpExceptions: true });
      const daten = teil.getContent();
      if (teil.getResponseCode() !== 206 || daten.length !== bis - ab + 1) throw new Error('Videodatei nicht lesbar, ' + teil.getResponseCode());
      const r = senden(ziel, daten, `bytes ${ab}-${bis}/${p.groesse}`), c = r.getResponseCode();
      if (c === 200 || c === 201) return abschliessen(r);
      if (c !== 308) throw new Error('YouTube ' + c + ' ' + r.getContentText().slice(0, 200));
      const n = weiter(r);
      if (n <= ab) throw new Error('Upload kommt nicht voran');
      ab = n;
    }
  } catch (e) {
    speicher.setProperty(key, String(Number(speicher.getProperty(key) || 0) + 1));
    throw new Error('Upload ' + p.titel + ': ' + e.message);
  }
  function abschliessen(r) {
    speicher.setProperty(key, 'fertig'); speicher.deleteProperty(sitzung);
    console.log(p.titel + ' hochgeladen: ' + JSON.parse(r.getContentText()).id);
  }
}

function senden(ziel, daten, bereich) {
  const o = { method: 'put', headers: { 'Content-Range': bereich }, muteHttpExceptions: true, followRedirects: false };
  if (daten) { o.payload = daten; o.contentType = 'video/mp4'; }
  return UrlFetchApp.fetch(ziel, o);
}
function weiter(r) { const h = r.getHeaders(), m = /-(\d+)$/.exec(h.Range || h.range || ''); return m ? Number(m[1]) + 1 : 0; }

function kanalVideos() {
  const kanal = YouTube.Channels.list('snippet,contentDetails', { mine: true }).items[0];
  if (!kanal || kanal.snippet.title !== 'Pylotekt') throw new Error('Falscher Kanal: Bitte beim Erlauben „Pylotekt“ auswählen.');
  return { videos: YouTube.PlaylistItems.list('snippet,status', { playlistId: kanal.contentDetails.relatedPlaylists.uploads, maxResults: 50 }).items || [] };
}

function ausstatten() {
  const speicher = PropertiesService.getScriptProperties();
  const auftraege = JSON.parse(holen('auftraege.json').getDataAsString());
  const { videos } = kanalVideos();
  const fehler = [];

  auftraege.forEach(a => {
    const v = videos.find(x => x.snippet.title.trim() === a.titel.trim());
    if (!v) return; // noch nicht hochgeladen
    const id = v.snippet.resourceId.videoId;
    const einmal = (name, tun) => {
      const key = id + ':' + name, stand = speicher.getProperty(key) || '';
      if (stand === 'fertig' || stand === '3') return; // erledigt oder dreimal gescheitert
      try { tun(); speicher.setProperty(key, 'fertig'); console.log(a.titel + ': ' + name + ' fertig'); }
      catch (e) { speicher.setProperty(key, String(Number(stand) + 1)); fehler.push(a.titel + ', ' + name + ': ' + e.message); }
    };
    if (a.titelbild) einmal('titelbild', () => YouTube.Thumbnails.set(id, holen(a.titelbild).setContentType('image/jpeg')));
    if (a.untertitel) einmal('untertitel', () => YouTube.Captions.insert(
      { snippet: { videoId: id, language: 'de', name: 'Deutsch', isDraft: false } }, 'snippet',
      holen(a.untertitel).setContentType('application/octet-stream')));
    if (a.kommentar && v.status.privacyStatus === 'public') einmal('kommentar', () => YouTube.CommentThreads.insert(
      { snippet: { videoId: id, topLevelComment: { snippet: { textOriginal: a.kommentar } } } }, 'snippet'));
  });
  if (fehler.length) throw new Error('YouTube: ' + fehler.join(' | '));
}

function adresse(pfad) { return QUELLE + pfad.split('/').map(encodeURIComponent).join('/'); }
function holen(pfad) { return UrlFetchApp.fetch(adresse(pfad) + '?t=' + Date.now()).getBlob(); }

/* ---- Kommentare ----
 * Der Briefkasten ist eine private Buffer-Vorlage: Das Script legt Kommentare und YouTube-Zahlen hinein, die Autopilot-Seite liest sie.
 * Eine Antwort ist eine eigene private Vorlage „Antwort“ mit {app, id, text}. Das Script verschickt sie einmal und löscht sie dann. */
const KASTEN = 'Pylotekt Briefkasten', ANTWORT = 'Pylotekt Antwort';

function buffer(query, variables) {
  const key = PropertiesService.getScriptProperties().getProperty('BUFFER_KEY').trim();
  const r = UrlFetchApp.fetch('https://api.buffer.com', { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + key }, payload: JSON.stringify({ query, variables }) });
  let j; try { j = JSON.parse(r.getContentText()); } catch (e) { j = {}; }
  const meldung = (j.errors || []).map(e => e.message).join(', ');
  if (!j.data) throw new Error('Buffer ' + r.getResponseCode() + (meldung ? ': ' + meldung.slice(0, 200) : ''));
  return { data: j.data, meldung };
}

function briefkasten(fehler) {
  const speicher = PropertiesService.getScriptProperties();
  if (!speicher.getProperty('BUFFER_KEY')) return; // noch nicht eingerichtet
  let org = speicher.getProperty('BUFFER_ORG');
  if (!org) { org = buffer('{ account { organizations { id } } }').data.account.organizations[0].id; speicher.setProperty('BUFFER_ORG', org); }

  const TEIL = { v: 'postTemplates(first: 100, input: $v) { edges { node { id title body } } }',
    k: 'engagementInboxByChannelIds(first: 60, input: $k) { edges { node { id serviceType text publishedAt publicUrl status parentId isOwnEngagement author { name username } ... on Comment { postId isDeleted isHidden } } } }' };
  const v = { organizationId: org, filter: { visibility: 'private' } };
  let a;
  try {
    a = buffer(`query($v: PostTemplatesInput!, $k: EngagementInboxByChannelIdsInput!) { ${TEIL.v} ${TEIL.k} }`,
      { v, k: { organizationId: org, engagementType: 'comment' } });
    if (a.meldung) fehler.push('Buffer: ' + a.meldung.slice(0, 200));
  } catch (e) { // Kommentare gehen nicht: Briefkasten trotzdem füllen, damit der Grund auf der Seite steht
    fehler.push(e.message);
    a = buffer(`query($v: PostTemplatesInput!) { ${TEIL.v} }`, { v });
  }
  const vorlagen = ((a.data.postTemplates || {}).edges || []).map(e => e.node);
  const kasten = vorlagen.find(x => x.title === KASTEN);
  let alt = {}; try { alt = JSON.parse(kasten.body); } catch (e) { /* noch leer */ }

  // 1. Antworten verschicken
  const post = (alt.post || []).filter(x => Date.now() - new Date(x.zeit) < 7 * 864e5);
  vorlagen.filter(x => x.title === ANTWORT).forEach(x => {
    const key = 'antwort:' + x.id; let p = {}, grund = '';
    try { p = JSON.parse(x.body); } catch (e) { grund = 'Antwort nicht lesbar'; }
    if (!grund && speicher.getProperty(key)) { grund = speicher.getProperty(key) === 'raus' ? 'raus' : 'Unklar, ob sie angekommen ist. Bitte in der App nachsehen.'; }
    else if (!grund) {
      speicher.setProperty(key, 'läuft'); // vor dem Senden merken: lieber einmal nachsehen als doppelt antworten
      try { antworten(p); grund = 'raus'; speicher.setProperty(key, 'raus'); } catch (e) { grund = e.message.slice(0, 200); }
    }
    if (!post.some(y => y.vorlage === x.id)) post.push({ vorlage: x.id, id: p.id, text: String(p.text || '').slice(0, 500), zeit: new Date().toISOString(), fehler: grund === 'raus' ? '' : grund });
    const d = buffer('mutation($i: DeletePostTemplateInput!) { deletePostTemplate(input: $i) { __typename ... on MutationError { message } } }', { i: { id: x.id } }).data.deletePostTemplate;
    if (d.__typename === 'EmptySuccess') speicher.deleteProperty(key);
  });

  // 2. Alles einsammeln
  const kommentare = [], kurz = t => String(t || '').slice(0, 600), yt = {};
  try {
    const kanal = YouTube.Channels.list('snippet,statistics', { mine: true }).items[0], { videos } = kanalVideos();
    const ids = videos.map(x => x.snippet.resourceId.videoId);
    yt.abos = kanal.statistics.hiddenSubscriberCount ? null : Number(kanal.statistics.subscriberCount);
    yt.videos = !ids.length ? [] : YouTube.Videos.list('snippet,status,statistics', { id: ids.join(',') }).items.map(x => ({ id: x.id, titel: x.snippet.title,
      oeffentlich: x.status.privacyStatus === 'public', wann: x.status.publishAt || x.snippet.publishedAt,
      aufrufe: Number(x.statistics.viewCount || 0), likes: Number(x.statistics.likeCount || 0), kommentare: Number(x.statistics.commentCount || 0) }));
    const eins = c => ({ id: c.id, wer: c.snippet.authorDisplayName, text: kurz(c.snippet.textDisplay), zeit: c.snippet.publishedAt, eigen: (c.snippet.authorChannelId || {}).value === kanal.id });
    (YouTube.CommentThreads.list('snippet,replies', { allThreadsRelatedToChannelId: kanal.id, maxResults: 50, order: 'time', textFormat: 'plainText' }).items || []).forEach(f => {
      const c = f.snippet.topLevelComment, dazu = ((f.replies || {}).comments || []).map(eins).sort((x, y) => x.zeit < y.zeit ? -1 : 1);
      kommentare.push(Object.assign(eins(c), { id: f.id, app: 'YouTube', video: f.snippet.videoId, link: `https://www.youtube.com/watch?v=${f.snippet.videoId}&lc=${f.id}`, dazu, offen: !eins(c).eigen && !dazu.some(x => x.eigen) }));
    });
  } catch (e) { fehler.push('YouTube-Kommentare: ' + e.message); kommentare.push(...(alt.kommentare || []).filter(x => x.app === 'YouTube')); }
  const NAME = { tiktok: 'TikTok', instagram: 'Instagram' };
  const roh = ((a.data.engagementInboxByChannelIds || {}).edges || []).map(e => e.node).filter(x => NAME[x.serviceType] && !x.isDeleted && !x.isHidden);
  const eins = x => ({ id: x.id, wer: x.author.username || x.author.name || '', text: kurz(x.text) || '(ohne Text)', zeit: x.publishedAt, eigen: x.isOwnEngagement });
  roh.forEach(x => {
    if (x.parentId && roh.some(y => y.id === x.parentId)) return; // steht unter seinem Kommentar
    const dazu = roh.filter(y => y.parentId === x.id).map(eins).sort((p, q) => p.zeit < q.zeit ? -1 : 1);
    kommentare.push(Object.assign(eins(x), { app: NAME[x.serviceType], post: x.postId, link: x.publicUrl, dazu, offen: !x.isOwnEngagement && x.status === 'unreplied' && !dazu.some(y => y.eigen) }));
  });
  if (!a.data.engagementInboxByChannelIds) kommentare.push(...(alt.kommentare || []).filter(x => x.app !== 'YouTube'));
  kommentare.sort((x, y) => (y.zeit || '') < (x.zeit || '') ? -1 : 1);
  // Einmal am Tag nachsehen, für welche Apps Buffer Kommentare hergibt
  let geht = {}; try { geht = JSON.parse(speicher.getProperty('BUFFER_GEHT')) || {}; } catch (e) { /* noch leer */ }
  if (!(Date.now() - geht.zeit < 864e5)) {
    try {
      const k = buffer('query($i: ConfigurationInput!) { configuration(input: $i) { channels { service engagement { engagementType isEnabled replying { supportsReplying } } } } }', { i: { organizationId: org } }).data.configuration.channels;
      geht = { zeit: Date.now(), apps: { YouTube: true } };
      k.forEach(c => { if (NAME[c.service]) { const e = c.engagement.find(x => x.engagementType === 'comment'); geht.apps[NAME[c.service]] = !!(e && e.isEnabled && e.replying.supportsReplying); } });
      speicher.setProperty('BUFFER_GEHT', JSON.stringify(geht));
    } catch (e) { fehler.push('Kontoprüfung: ' + e.message); }
  }

  // 3. Hineinlegen, aber nur bei Änderungen oder alle drei Stunden (spart Buffer-Aufrufe)
  const neu = { geht: geht.apps || { YouTube: true }, youtube: yt.videos ? yt : alt.youtube, post, fehler: fehler.map(x => String(x).slice(0, 300)), kommentare };
  const ohne = Object.assign({}, alt); delete ohne.stand;
  if (kasten && JSON.stringify(ohne) === JSON.stringify(neu) && Date.now() - new Date(alt.stand) < 105e5) return;
  let n = 60;
  while (true) { // passt es nicht hinein, nur die neuesten Kommentare nehmen
    neu.kommentare = kommentare.slice(0, n);
    const body = JSON.stringify(Object.assign({ stand: new Date().toISOString() }, neu)), basis = { title: KASTEN, body, description: 'Wird vom Autopiloten benutzt, bitte nicht löschen' };
    const d = kasten ? buffer('mutation($i: UpdatePostTemplateInput!) { x: updatePostTemplate(input: $i) { __typename ... on MutationError { message } } }', { i: Object.assign({ id: kasten.id }, basis) })
      : buffer('mutation($i: CreatePostTemplateInput!) { x: createPostTemplate(input: $i) { __typename ... on MutationError { message } } }', { i: Object.assign({ organizationId: org, visibility: 'private' }, basis) });
    if (/Success$/.test(d.data.x.__typename)) return;
    if (n <= 5) throw new Error('Briefkasten: ' + d.data.x.message);
    n = Math.floor(n / 2);
  }
}

function antworten(p) {
  if (!p.id || !String(p.text || '').trim()) throw new Error('Antwort ist leer');
  if (p.app === 'YouTube') { YouTube.Comments.insert({ snippet: { parentId: p.id, textOriginal: p.text } }, 'snippet'); return; }
  const d = buffer('mutation($i: ReplyToEngagementInput!) { replyToEngagement(input: $i) { __typename ... on MutationError { message } } }',
    { i: { engagementId: p.id, engagementType: 'comment', text: p.text } });
  const x = d.data.replyToEngagement;
  if (!x || x.__typename !== 'ReplyToEngagementSuccess') throw new Error((x && x.message) || d.meldung || 'Buffer hat die Antwort nicht angenommen');
}
