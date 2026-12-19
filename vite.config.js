import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import { empreinte } from './src/empreinte.js'

// En local seulement (npm run dev) : l'application écrit dans public/parcours/.
// Le site publié ne peut rien modifier.
const enregistrement = {
  name: 'enregistrement',
  apply: 'serve',
  configureServer(serveur) {
    serveur.middlewares.use('/enregistrer', async (req, res) => {
      const repondre = (code, texte = '') => {
        res.statusCode = code
        res.end(texte)
      }
      try {
        const nom = req.url.slice(1)
        if (req.method !== 'POST' || !/^[\w-]+\.json$/.test(nom)) return repondre(400, 'demande invalide')
        // refuse les demandes venant d'un autre site ouvert dans le navigateur
        if (!req.headers.origin || new URL(req.headers.origin).host !== req.headers.host) return repondre(403, 'origine refusée')
        let corps = ''
        req.setEncoding('utf8')
        for await (const morceau of req) corps += morceau
        const { base, texte } = JSON.parse(corps)
        if (!Array.isArray(JSON.parse(texte).trace)) return repondre(400, 'contenu invalide')
        const chemin = resolve(serveur.config.publicDir, 'parcours', nom)
        const actuel = await readFile(chemin, 'utf8').catch(() => null)
        if (empreinte(actuel) !== base) return repondre(409, 'le fichier a changé entre-temps')
        await writeFile(chemin, texte)
        repondre(200)
      } catch (e) {
        repondre(500, e.message)
      }
    })
  },
}

export default defineConfig({ plugins: [enregistrement] })
