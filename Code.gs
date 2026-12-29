/**
 * Pylotekt Studio: lädt Videos auf YouTube hoch (youtube.json) und setzt dort
 * Titelbild, Untertitel und ersten Kommentar (auftraege.json).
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
