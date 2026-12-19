// Tout ce qui change d'une édition à l'autre est ici.
// Les heures de départ et les vitesses se règlent dans l'application.

export const titre = 'Parcours SPM'

// reçoit les fichiers des personnes qui proposent une modification (visible sur le site)
export const contact = 'tjeanpierre757@gmail.com'

// fichier : dans public/parcours/
// contreLaMontre : départs un par un, les horaires vont du premier au dernier coureur
export const jours = [
  { nom: 'Prologue', date: '23 avril 2027', fichier: 'prologue.json', contreLaMontre: true, couleur: '#1f4fd8' },
  { nom: 'Samedi', date: '24 avril 2027', fichier: 'samedi.json', couleur: '#c4168a' },
  { nom: 'Dimanche', date: '25 avril 2027', fichier: 'dimanche.json', couleur: '#0b7a3b' },
]

// code   : donne la référence, par exemple S pour « POI_S #012 »
// unique : référence fixe, un seul point de ce type par jour
// mots   : à l'import, un repère sans référence dont le nom commence ainsi prend ce type
// parPassage : sur une boucle, chaque passage a son propre numéro
// loin   : garde son picto en vue d'ensemble, les autres deviennent de simples points de couleur
// personnes : effectif par défaut sur le poste
// zone   : début ou fin d'une zone, les deux portent le même numéro
export const types = [
  { id: 'fictif', loin: true, nom: 'Départ fictif', sigle: 'DF', auto: true, fond: '#ffffff', texte: '#000000' },
  { id: 'depart', loin: true, nom: 'Départ réel', sigle: 'D', unique: 'START', mots: ['depart'], fond: '#000000', texte: '#ffffff' },
  { id: 'arrivee', loin: true, nom: 'Arrivée', sigle: 'A', unique: 'FINISH', mots: ['arrivee'], fond: '#000000', texte: '#ffffff' },
  { id: 'sprint', loin: true, nom: 'Sprint', sigle: 'SP', code: 'SP', parPassage: true, fond: '#000000', texte: '#ffffff' },
  { id: 'gpm', loin: true, nom: 'GPM', sigle: 'GPM', code: 'GPM', parPassage: true, fond: '#000000', texte: '#ffffff' },
  { id: 'signaleur', nom: 'Signaleur', sigle: 'S', code: 'S', mots: ['sig'], personnes: 1, fond: '#f2c200', texte: '#000000' },
  { id: 'moto', nom: 'Moto', sigle: 'M', code: 'M', mots: ['moto', 'motard'], personnes: 1, fond: '#e8710a', texte: '#000000' },
  { id: 'barriere', nom: 'Barrière', sigle: 'B', code: 'B', mots: ['barr'], forme: 'carre', fond: '#c62828', texte: '#ffffff' },
  { id: 'vigilance', nom: 'Vigilance', sigle: '!', code: 'V', forme: 'triangle', fond: '#ffffff', texte: '#c00000' },
  { id: 'ravito-debut', loin: true, nom: 'Ravitaillement début', sigle: 'RD', code: 'RD', zone: { nom: 'ravitaillement', libelle: 'Ravitaillement', bout: 'debut' }, fond: '#7fd0f5', texte: '#000000' },
  { id: 'ravito-fin', nom: 'Ravitaillement fin', sigle: 'RF', code: 'RF', zone: { nom: 'ravitaillement', libelle: 'Ravitaillement', bout: 'fin' }, fond: '#7fd0f5', texte: '#000000' },
  { id: 'poubelle-debut', nom: 'Zone poubelle début', sigle: 'PD', code: 'PD', zone: { nom: 'poubelle', libelle: 'Poubelle', bout: 'debut' }, fond: '#7a5230', texte: '#ffffff' },
  { id: 'poubelle-fin', nom: 'Zone poubelle fin', sigle: 'PF', code: 'PF', zone: { nom: 'poubelle', libelle: 'Poubelle', bout: 'fin' }, fond: '#7a5230', texte: '#ffffff' },
  // repères importés dont le nom n'a pas été reconnu
  { id: 'autre', nom: 'Non reconnu', sigle: '?', fond: '#888888', texte: '#ffffff' },
]
