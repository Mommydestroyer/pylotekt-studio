/**
 * Pylotekt Studio: setzt Titelbild, Untertitel und ersten Kommentar von selbst.
 * Läuft stündlich im Google-Konto von Pylotekt. Die Aufträge schreibt Claude in das Repo unten.
 * Einmal nötig: appsscript.json ersetzen (Projekteinstellungen, Manifestdatei anzeigen), dann „einrichten“ ausführen.
 */
const QUELLE = 'https://raw.githubusercontent.com/Mommydestroyer/pylotekt-studio/main/';

function einrichten() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('studio').timeBased().everyHours(1).create();
  studio();
}

function studio() {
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
  if (fehler.length) throw new Error(fehler.join(' | ')); // Google schickt dann eine Mail
}

function holen(pfad) {
  return UrlFetchApp.fetch(QUELLE + pfad.split('/').map(encodeURIComponent).join('/') + '?t=' + Date.now()).getBlob();
}
