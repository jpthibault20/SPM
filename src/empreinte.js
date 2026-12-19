// Permet de savoir si un fichier a changé entre-temps.
export function empreinte(s) {
  let h = 0
  for (let i = 0; i < (s?.length ?? 0); i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return h
}
