// Rangement de la bibliothèque en dossiers + détection des doublons « probables ». Module sans dépendance (navigateur et Node).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Organize = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const MISC = '_Divers';
  const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
  const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const baseName = (p) => String(p).split(/[\\/]/).pop();
  const joinPath = (...a) => a.join('\\').replace(/[\\/]+/g, '\\');

  /** Nom de dossier valide sous Windows. */
  function safeName(s) {
    let n = String(s).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 80);
    if (!n) n = MISC;
    if (RESERVED.test(n)) n = '_' + n;
    return n;
  }

  /** Auteur d'une vidéo ; à défaut, le début du nom de fichier « Auteur - Titre.mp4 ». */
  function authorOf(v) {
    if (v.creator && v.creator !== 'Inconnu') return v.creator;
    const m = /^(.{2,40}?) - /.exec(baseName(v.path).replace(/\.mp4$/i, ''));
    return m ? m[1].trim() : '';
  }

  const MODES = {
    author: { label: 'Par auteur' },
    lang: { label: 'Par langue parlée' },
    duration: { label: 'Par durée' },
    rating: { label: 'Par niveau' },
    month: { label: 'Par mois de téléchargement' },
  };
  const RATING = { 1: '1 - À supprimer', 2: '2 - Bof', 3: '3 - Moyen', 4: '4 - Très sympa', 5: '5 - Top' };

  function langName(code) {
    if (!code || code === 'und') return '_Langue non détectée';
    try {
      const n = new Intl.DisplayNames(['fr'], { type: 'language' }).of(code);
      return n ? n.charAt(0).toUpperCase() + n.slice(1) : code;
    } catch {
      return code;
    }
  }

  /**
   * videos : liste à ranger (hors ligne déjà exclues par l'appelant).
   * o : { mode, dest, destOf (v => dossier racine, facultatif : prioritaire sur dest), min (vidéos minimum par dossier d'auteur), shortMax, longMin (minutes) }
   * Retourne { moves: [{ id, from, to, folder }], folders: { nom: nombre }, already } ; `already` = déjà bien rangées.
   */
  function plan(videos, o) {
    const mode = MODES[o.mode] ? o.mode : 'author';
    const min = Math.max(1, o.min || 2);
    const shortMax = (o.shortMax || 5) * 60;
    const longMin = (o.longMin || 20) * 60;
    const names = new Map(); // id -> dossier
    if (mode === 'author') {
      const count = new Map();
      const raw = new Map();
      for (const v of videos) {
        const a = authorOf(v);
        raw.set(v.id, a);
        if (a) count.set(fold(a), (count.get(fold(a)) || 0) + 1);
      }
      for (const v of videos) {
        const a = raw.get(v.id);
        names.set(v.id, a && count.get(fold(a)) >= min ? safeName(a) : MISC);
      }
    } else {
      for (const v of videos) {
        let n;
        if (mode === 'lang') n = langName(v.lang);
        else if (mode === 'duration') n = !v.duration ? '_Durée inconnue' : v.duration < shortMax ? 'Courtes' : v.duration >= longMin ? 'Longues' : 'Moyennes';
        else if (mode === 'rating') n = RATING[v.rating] || 'Non classées';
        else n = /^\d{4}-\d{2}/.test(v.date || '') ? v.date.slice(0, 7) : '_Date inconnue';
        names.set(v.id, safeName(n));
      }
    }
    // Deux auteurs qui ne diffèrent que par la casse partagent un dossier (Windows ne distingue pas).
    const canon = new Map();
    const moves = [];
    const folders = {};
    let already = 0;
    for (const v of videos) {
      let f = names.get(v.id);
      const rootDir = (o.destOf && o.destOf(v)) || o.dest;
      const k = (rootDir + '|' + f).toLowerCase();
      if (!canon.has(k)) canon.set(k, f);
      f = canon.get(k);
      const to = joinPath(rootDir, f, baseName(v.path));
      if (to.toLowerCase() === String(v.path).replace(/[\\/]+/g, '\\').toLowerCase()) {
        already++;
        continue;
      }
      moves.push({ id: v.id, from: v.path, to, folder: f });
      folders[f] = (folders[f] || 0) + 1;
    }
    return { moves, folders, already };
  }

  /** Titre ramené à l'essentiel pour comparer : sans « Auteur - », accents, ponctuation, « (1) », « partie 2 » conservé. */
  function normTitle(v) {
    let t = baseName(v.path).replace(/\.mp4$/i, '').replace(/\(\d+\)\s*$/, '');
    t = t.replace(/^.{2,40}? - /, '');
    return fold(t).replace(/[^a-z0-9]+/g, '');
  }

  /**
   * Doublons probables : fichiers de contenu différent (empreintes distinctes) qui ont l'air d'être la même vidéo.
   * Deux critères stricts, comparés deux à deux (pas de chaînage) :
   *  - même titre (hors auteur, ≥ 10 caractères utiles) ET durée à ± 2 s ;
   *  - même durée à ± 1 s ET taille à 0,05 % près ET (durée ≥ 60 s) — même fichier ré-enregistré / renommé.
   * Retourne des groupes de ≥ 2 vidéos, la plus grosse en premier.
   */
  function similar(videos) {
    const list = videos.filter((v) => !v.offline);
    const titles = list.map(normTitle);
    const parent = list.map((_, i) => i);
    const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    const link = (a, b) => (parent[find(a)] = find(b));
    const dur = (i) => list[i].duration || 0;
    // Titres identiques
    const byTitle = new Map();
    list.forEach((v, i) => {
      if (titles[i].length < 10) return;
      if (!byTitle.has(titles[i])) byTitle.set(titles[i], []);
      byTitle.get(titles[i]).push(i);
    });
    for (const ids of byTitle.values()) {
      for (let k = 1; k < ids.length; k++) if (!dur(ids[0]) || !dur(ids[k]) || Math.abs(dur(ids[0]) - dur(ids[k])) <= 2) link(ids[0], ids[k]);
    }
    // Même durée et taille quasi identique
    const order = list.map((_, i) => i).sort((a, b) => dur(a) - dur(b));
    for (let x = 0; x < order.length; x++) {
      const a = order[x];
      if (dur(a) < 60) continue;
      for (let y = x + 1; y < order.length && dur(order[y]) - dur(a) <= 1; y++) {
        const b = order[y];
        const sa = list[a].size || 1;
        const sb = list[b].size || 1;
        if (Math.abs(sa - sb) / Math.max(sa, sb) <= 0.0005) link(a, b);
      }
    }
    const groups = new Map();
    list.forEach((v, i) => {
      const r = find(i);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r).push(v);
      v._nt = titles[i];
    });
    // Groupe « sûr » : au moins deux fichiers ont le même titre. Sinon (même durée et taille seulement) : à vérifier.
    return [...groups.values()]
      .filter((g) => g.length > 1)
      .map((g) => {
        g.strong = new Set(g.map((v) => v._nt).filter((t) => t.length >= 10)).size < g.length;
        return g;
      })
      .map((g) => g.sort((a, b) => (b.size || 0) - (a.size || 0) || (b.duration || 0) - (a.duration || 0)))
      .sort((a, b) => (b.strong ? 1 : 0) - (a.strong ? 1 : 0) || b.length - a.length || (b[0].size || 0) - (a[0].size || 0));
  }

  return { plan, similar, safeName, MODES, MISC };
});
