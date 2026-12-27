/**
 * Pylotekt Studio: plant Videos über Buffer ein (posten.json) und setzt auf YouTube
 * Titelbild, Untertitel und ersten Kommentar (auftraege.json).
 * Läuft stündlich im Google-Konto von Pylotekt. Die Aufträge schreibt Claude in das Repo unten.
 * Einmal nötig: appsscript.json ersetzen (Projekteinstellungen, Manifestdatei anzeigen), dann „einrichten“ ausführen.
 * Buffer-Schlüssel: Projekteinstellungen, Skripteigenschaften, Name BUFFER_KEY. Er gehört nie in diese Datei oder ins Repo.
 */
const QUELLE = 'https://raw.githubusercontent.com/Mommydestroyer/pylotekt-studio/main/';
const ORG = '6b31536dbd49fedec06d68de';
const KANAELE = { YouTube: '6b3153e6ff36e1dda2ffbcdd', TikTok: '6b31540dff36e1dda2ffc059', Instagram: '6b3153bdff36e1dda2ffb91c' };

function einrichten() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('studio').timeBased().everyHours(1).create();
  studio();
}

function studio() {
  const fehler = [];
  [planen, ausstatten].forEach(f => { try { f(); } catch (e) { fehler.push(e.message); } });
  if (fehler.length) throw new Error(fehler.join(' | ')); // Google schickt dann eine Mail
}

/** Trägt Beiträge aus posten.json in Buffer ein: [{id, wann, video, kanal, text, metadata}] */
function planen() {
  const speicher = PropertiesService.getScriptProperties();
  if (!speicher.getProperty('BUFFER_KEY')) return; // Buffer-Teil ist noch nicht eingerichtet
  const offen = JSON.parse(holen('posten.json').getDataAsString()).filter(p => speicher.getProperty('post:' + p.id) !== 'fertig');
  if (!offen.length) return;
  const vorhanden = buffer(`query($i: PostsInput!) { posts(first: 100, input: $i) { edges { node { dueAt channelId } } } }`,
    { i: { organizationId: ORG, filter: { status: ['scheduled', 'sending', 'sent'], channelIds: Object.values(KANAELE),
      dueAt: { start: new Date(Date.now() - 864e5).toISOString() } } } }).posts.edges.map(e => e.node);
  const fehler = [];
  offen.forEach(p => {
    const key = 'post:' + p.id, versuche = Number(speicher.getProperty(key) || 0), zeit = new Date(p.wann).getTime();
    if (versuche >= 3) return; // dreimal gescheitert, nicht endlos Mails schicken
    try {
      if (!KANAELE[p.kanal]) throw new Error('Kanal unbekannt');
      const gleich = vorhanden.some(v => v.channelId === KANAELE[p.kanal] && Math.abs(new Date(v.dueAt) - zeit) < 6e4);
      if (!gleich) {
        if (!(zeit > Date.now() + 6e5)) throw new Error('Termin liegt in der Vergangenheit');
        const video = datei(p.video);
        if (!video) return; // Buffer lädt noch, nächste Stunde weiter
        const a = buffer(`mutation($i: CreatePostInput!) { createPost(input: $i) {
          ... on PostActionSuccess { post { id } } ... on MutationError { message } } }`,
          { i: { channelId: KANAELE[p.kanal], text: p.text, mode: 'customScheduled', schedulingType: 'automatic',
            dueAt: new Date(zeit).toISOString(), assets: [{ video: { id: video } }], metadata: p.metadata } }).createPost;
        if (!a.post) throw new Error(a.message || 'Buffer hat den Beitrag abgelehnt');
        console.log(p.id + ' eingeplant');
      }
      speicher.setProperty(key, 'fertig');
    } catch (e) { speicher.setProperty(key, String(versuche + 1)); fehler.push(p.id + ': ' + e.message); }
  });
  if (fehler.length) throw new Error('Buffer: ' + fehler.join(' | '));
}

/** Buffer lädt das Video selbst aus dem Repo. Gibt die Datei-ID zurück oder null, solange es noch lädt. */
function datei(pfad) {
  const speicher = PropertiesService.getScriptProperties(), key = 'datei:' + pfad;
  let id = speicher.getProperty(key);
  if (!id) {
    const r = UrlFetchApp.fetch('https://uploads.buffer.com/uploads/url', { method: 'post', contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + speicher.getProperty('BUFFER_KEY'), Prefer: 'wait=45' }, muteHttpExceptions: true,
      payload: JSON.stringify({ url: adresse(pfad), metadata: { filename: pfad.split('/').pop(), organizationId: ORG } }) });
    const a = JSON.parse(r.getContentText() || '{}');
    if (r.getResponseCode() >= 300 || !a.id) throw new Error('Upload ' + r.getResponseCode() + ' ' + (a.error || ''));
    speicher.setProperty(key, id = a.id);
    if (a.status === 'ready') return id;
  }
  const n = buffer(`query($i: AssetsInput!) { assets(input: $i) { edges { node { id status } } } }`,
    { i: { organizationId: ORG, ids: [id] } }).assets.edges.map(e => e.node).find(x => x.id === id);
  if (n && n.status === 'ready') return id;
  if (n && n.status === 'processing') return null;
  speicher.deleteProperty(key); // fehlgeschlagen oder gelöscht: beim nächsten Mal neu hochladen
  throw new Error('Buffer konnte das Video nicht laden');
}

function buffer(query, variables) {
  const r = UrlFetchApp.fetch('https://api.buffer.com', { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + PropertiesService.getScriptProperties().getProperty('BUFFER_KEY') },
    payload: JSON.stringify({ query, variables }) });
  const a = JSON.parse(r.getContentText() || '{}');
  if (r.getResponseCode() >= 300 || (a.errors && a.errors.length) || !a.data)
    throw new Error('Buffer ' + r.getResponseCode() + ' ' + ((a.errors && a.errors[0].message) || ''));
  return a.data;
}

function ausstatten() {
  const speicher = PropertiesService.getScriptProperties();
  const auftraege = JSON.parse(holen('auftraege.json').getDataAsString());
  const kanal = YouTube.Channels.list('snippet,contentDetails', { mine: true }).items[0];
  if (!kanal || kanal.snippet.title !== 'Pylotekt') throw new Error('Falscher Kanal: Bitte beim Erlauben „Pylotekt“ auswählen.');
  const videos = YouTube.PlaylistItems.list('snippet,status', {
    playlistId: kanal.contentDetails.relatedPlaylists.uploads, maxResults: 50 }).items || [];
  const fehler = [];

  auftraege.forEach(a => {
    const v = videos.find(x => x.snippet.title.trim() === a.titel.trim());
    if (!v || v.status.privacyStatus !== 'public') return; // noch nicht online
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
    if (a.kommentar) einmal('kommentar', () => YouTube.CommentThreads.insert(
      { snippet: { videoId: id, topLevelComment: { snippet: { textOriginal: a.kommentar } } } }, 'snippet'));
  });
  if (fehler.length) throw new Error('YouTube: ' + fehler.join(' | '));
}

function adresse(pfad) { return QUELLE + pfad.split('/').map(encodeURIComponent).join('/'); }
function holen(pfad) { return UrlFetchApp.fetch(adresse(pfad) + '?t=' + Date.now()).getBlob(); }
