import zlib from 'zlib'
import express from 'express'
import fs from 'fs'
import path from 'path'
import { initDb, executeQuery, restoreDbData, pool, reconcileOrdersUsersDb, recoverMissingProductPrices, getSyncStatus } from './db.js'

// Initialize database schema
initDb().catch(err => console.error('Database initialization error:', err));

const app = express()
app.use(express.json({ limit: '50mb' }))
app.use(express.urlencoded({ limit: '50mb', extended: true }))

// Native Gzip compression middleware to drastically cut internet GB consumption
app.use((req, res, next) => {
  const acceptEncoding = req.headers['accept-encoding'] || ''
  if (!acceptEncoding.includes('gzip')) return next()

  const originalSend = res.send.bind(res)
  res.send = function (body) {
    if (res.headersSent || res.getHeader('Content-Encoding')) return originalSend(body)

    if (body && (typeof body === 'string' || Buffer.isBuffer(body))) {
      const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8')
      if (buffer.length > 1024) {
        zlib.gzip(buffer, { level: 6 }, (err, compressed) => {
          if (err || !compressed) {
            console.warn('Gzip compression fallback:', err?.message)
            return originalSend(body)
          }
          if (res.headersSent) return
          res.setHeader('Content-Encoding', 'gzip')
          res.setHeader('Content-Length', compressed.length)
          if (!res.getHeader('Content-Type')) {
            res.setHeader('Content-Type', 'application/json; charset=utf-8')
          }
          return originalSend(compressed)
        })
        return res
      }
    }
    return originalSend(body)
  }
  next()
})

// Image static serving and upstream proxy fallback
const FOTOS_DIRS = [
  path.resolve('dist/fotos'),
  path.resolve('public/fotos'),
  path.resolve('dist'),
  path.resolve('public')
]

// Ensure directories exist
FOTOS_DIRS.slice(0, 2).forEach(dir => {
  if (!fs.existsSync(dir)) {
    try { fs.mkdirSync(dir, { recursive: true }) } catch {}
  }
})

// Serve static fotos directly via Express
app.use('/fotos', express.static(path.resolve('dist/fotos'), { maxAge: '1y', immutable: true }))
app.use('/fotos', express.static(path.resolve('public/fotos'), { maxAge: '1y', immutable: true }))

const findLocalFoto = (filename) => {
  for (const dir of FOTOS_DIRS) {
    const fullPath = path.join(dir, filename)
    if (fs.existsSync(fullPath)) {
      try {
        const stat = fs.statSync(fullPath)
        if (stat.size > 100) return fullPath
      } catch {}
    }
  }
  return null
}

const handleImageRequest = async (req, res) => {
  try {
    const filename = req.params.filename
    if (!filename || !/^[a-zA-Z0-9_\-\.]+$/.test(filename)) {
      return res.status(400).send('Invalid image name')
    }

    // 1. Return from disk if present in any fotos directory
    const localFile = findLocalFoto(filename)
    if (localFile) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      res.setHeader('Content-Type', filename.endsWith('.webp') ? 'image/webp' : filename.endsWith('.png') ? 'image/png' : 'image/jpeg')
      return fs.createReadStream(localFile).pipe(res)
    }

    // 2. Fetch upstream from Minha Rota with required Referer if not found locally
    const upstreamUrl = `https://thsmdistribuidora.minharota.net/controller/fotos/${filename}`
    try {
      const upstreamRes = await fetch(upstreamUrl, {
        headers: {
          'Referer': 'https://thsmdistribuidora.minharota.net/',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        }
      })

      if (upstreamRes.ok) {
        const contentType = upstreamRes.headers.get('content-type') || (filename.endsWith('.webp') ? 'image/webp' : 'image/jpeg')
        const buffer = Buffer.from(await upstreamRes.arrayBuffer())

        if (buffer.length > 200) {
          const cachePath = path.resolve('public/fotos', filename)
          fs.writeFile(cachePath, buffer, () => {})
          const distPath = path.resolve('dist/fotos', filename)
          if (fs.existsSync(path.resolve('dist/fotos'))) {
            fs.writeFile(distPath, buffer, () => {})
          }
        }

        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
        res.setHeader('Content-Type', contentType)
        return res.send(buffer)
      }
    } catch (upstreamErr) {
      console.warn('Upstream image fetch failed:', upstreamErr.message)
    }

    // 3. Fallback: serve default THSM logo instead of broken image
    const fallbackLogo = findLocalFoto('thsmdistribuidora.webp')
    if (fallbackLogo) {
      res.setHeader('Content-Type', 'image/webp')
      return fs.createReadStream(fallbackLogo).pipe(res)
    }

    return res.status(404).send('Imagem não encontrada')
  } catch (err) {
    console.error('Image proxy error:', err.message)
    res.status(502).send('Error retrieving image')
  }
}

app.get('/fotos/:filename', handleImageRequest)
app.get('/api/foto/:filename', handleImageRequest)
app.get('/controller/fotos/:filename', handleImageRequest)


// GET API endpoint for fluxo_whatsapp (PostgREST / Supabase REST compatibility & API endpoint)
const handleFluxoWhatsappQuery = async (req, res) => {
  try {
    let rawPhone = req.query.telefone || req.query.phone || ''
    if (typeof rawPhone === 'string' && rawPhone.startsWith('eq.')) {
      rawPhone = rawPhone.slice(3)
    }

    const cleanDigits = String(rawPhone || '').replace(/\D/g, '')
    const normPhone = cleanDigits ? (cleanDigits.startsWith('55') ? cleanDigits : '55' + cleanDigits) : ''
    const rawNo55 = cleanDigits ? cleanDigits.replace(/^55/, '') : ''

    let sql = 'SELECT * FROM "fluxo_whatsapp"'
    const params = []

    if (rawPhone) {
      params.push(
        String(rawPhone),
        `${String(rawPhone).replace(/@.*$/, '')}@s.whatsapp.net`,
        normPhone,
        `${normPhone}@s.whatsapp.net`,
        rawNo55,
        `${rawNo55}@s.whatsapp.net`
      )
      sql += ' WHERE "telefone" = $1 OR "telefone" = $2 OR "telefone" = $3 OR "telefone" = $4 OR "telefone" = $5 OR "telefone" = $6'
    }

    sql += ' ORDER BY "id" DESC LIMIT 50'
    const result = await pool.query(sql, params.length ? params : undefined)
    res.json(result.rows || [])
  } catch (err) {
    console.error('Error querying fluxo_whatsapp:', err.message)
    res.status(500).json({ error: err.message })
  }
}

app.get('/rest/v1/fluxo_whatsapp', handleFluxoWhatsappQuery)
app.get('/api/fluxo_whatsapp', handleFluxoWhatsappQuery)

// Trigger database restore from local JSON backups
app.get('/api/restore-db', async (req, res) => {
  try {
    const results = await restoreDbData()
    res.json({ success: true, results })
  } catch (err) {
    console.error('API /api/restore-db error:', err.message)
    res.status(500).json({ success: false, error: err.message })
  }
})

// Endpoint to reconcile orders missing user_id
app.all('/api/reconcile-orders', async (req, res) => {
  try {
    const result = await reconcileOrdersUsersDb()
    res.json({ success: true, result })
  } catch (err) {
    console.error('API /api/reconcile-orders error:', err.message)
    res.status(500).json({ success: false, error: err.message })
  }
})

// Endpoint to recover missing product prices from order history
app.all('/api/recover-prices', async (req, res) => {
  try {
    const result = await recoverMissingProductPrices()
    res.json({ success: true, result })
  } catch (err) {
    console.error('API /api/recover-prices error:', err.message)
    res.status(500).json({ success: false, error: err.message })
  }
})

// Temporary test endpoint to inspect database rows
app.get('/api/test-db', async (req, res) => {
  try {
    const result = await executeQuery({ action: 'select', table: 'produtos' })
    const sample = result.data.filter(p => !p.nome || p.deleted)
    res.json({ total: result.data.length, sample: sample.slice(0, 10) })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// Lightweight sync version check (~180 bytes) to avoid downloading MBs when nothing changed
app.get('/api/sync-version', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate')
  const status = await getSyncStatus()
  res.json(status)
})

// DB Query Proxy Endpoint
app.post('/api/db', async (req, res) => {
  try {
    const result = await executeQuery(req.body)
    if (result.error) {
      return res.status(400).json(result)
    }
    res.json(result)
  } catch (err) {
    console.error('API /api/db error:', err.message)
    res.status(500).json({ data: null, error: { message: err.message } })
  }
})

// Check if phone already exists in usuarios
app.post('/api/check-phone', async (req, res) => {
  try {
    const raw = req.body?.phone || req.body?.telefone || ''
    if (!raw) return res.json({ exists: false, user: null })

    const cleanDigits = String(raw).replace(/\D/g, '')
    if (cleanDigits.length < 10) return res.json({ exists: false, user: null })

    const norm = cleanAndNormalizePhone(raw)
    const rawOnly = norm.replace(/^55/, '')

    const query = `
      SELECT id, nome, email, telefone, endereco
      FROM usuarios
      WHERE telefone = \$1 
         OR telefone = \$2 
         OR regexp_replace(telefone, '\\D', '', 'g') = \$1
         OR regexp_replace(telefone, '\\D', '', 'g') = \$2
         OR telefone LIKE '%' || \$2
      LIMIT 1
    `
    const { rows } = await pool.query(query, [norm, rawOnly])
    if (rows && rows.length > 0) {
      const u = rows[0]
      const senhaVal = (u.endereco?.senha || '').trim()
      return res.json({
        exists: true,
        user: {
          id: u.id,
          nome: u.nome || '',
          email: u.email || '',
          telefone: u.telefone,
          hasSenha: Boolean(senhaVal),
          cidade: u.endereco?.cidade || '',
          bairro: u.endereco?.bairro || '',
          rua: u.endereco?.rua || '',
          numero: u.endereco?.numero || '',
          cep: u.endereco?.cep || '',
          cpf: u.endereco?.cpf || ''
        }
      })
    }
    return res.json({ exists: false, user: null })
  } catch (err) {
    console.error('API /api/check-phone error:', err.message)
    res.status(500).json({ exists: false, error: err.message })
  }
})

// Create user endpoint (WhatsApp Bot Integration)
app.post('/api/criar-usuario', async (req, res) => {
  try {
    const body = req.body
    const dados = typeof body.dados === 'string' ? JSON.parse(body.dados) : (body.dados || {})

    const telefone = cleanAndNormalizePhone(body.telefone || '')
    if (!telefone) return res.status(400).json({ error: 'telefone é obrigatório' })

    const nome = dados.nome || body.nome || ''

    // Check if user already exists (to preserve existing password)
    const { data: existing } = await executeQuery({
      action: 'select',
      table: 'usuarios',
      args: 'endereco',
      filters: [{ type: 'eq', column: 'telefone', value: telefone }],
      maybeSingle: true
    })
    const existingSenha = existing?.endereco?.senha || ''

    // Generate password: padrao unico 1234
    const senha = existingSenha || '1234'

    const endereco = {
      ...(existing?.endereco || {}),
      rua: dados.logradouro || dados.rua || '',
      numero: dados.numero || '',
      bairro: dados.bairro || '',
      cidade: dados.cidade || '',
      estado: dados.estado || '',
      cep: dados.cep || '',
      revende: dados.revende || '',
      trabalha_fora: dados.trabalha_fora || '',
      horario_trabalho: dados.horario_trabalho || '',
      origem: existing?.endereco?.origem || 'BOT',
      senha
    }

    const { data, error } = await executeQuery({
      action: 'upsert',
      table: 'usuarios',
      args: {
        values: { telefone, nome, endereco },
        options: { onConflict: 'telefone' }
      },
      single: true
    })

    if (error) {
      console.error('DB error during user creation:', error.message)
      return res.status(500).json({ error: error.message })
    }

    const loginLink = `https://thsmdistribuidora.com/?login=${Buffer.from(telefone).toString('base64')}`

    res.json({ success: true, usuario: data, senha_gerada: existingSenha ? false : true, loginLink })
  } catch (err) {
    console.error('Server error:', err.message)
    res.status(500).json({ error: err.message })
  }
})

// Gzip-compressed static asset serving with immutable cache for hashed /assets/*
const staticGzipCache = new Map()
const COMPRESSIBLE_EXTS = /\.(js|css|html|json|svg|txt|csv)$/i

app.use((req, res, next) => {
  if (req.method !== 'GET') return next()
  const acceptEncoding = req.headers['accept-encoding'] || ''
  if (!acceptEncoding.includes('gzip')) return next()
  if (req.path.startsWith('/api/') || req.path.startsWith('/fotos/') || req.path.startsWith('/rest/') || req.path === '/sw.js') return next()
  if (!COMPRESSIBLE_EXTS.test(req.path)) return next()

  const relPath = req.path.replace(/^\/+/, '')
  const filePath = path.resolve('dist', relPath)
  if (!filePath.startsWith(path.resolve('dist')) || !fs.existsSync(filePath)) return next()
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.size < 1024) return next()

    const isImmutableAsset = req.path.startsWith('/assets/')
    let gz = staticGzipCache.get(filePath)
    if (!gz || gz.mtimeMs !== stat.mtimeMs) {
      const raw = fs.readFileSync(filePath)
      const compressed = zlib.gzipSync(raw, { level: 6 })
      gz = { compressed, mtimeMs: stat.mtimeMs }
      if (staticGzipCache.size < 200) staticGzipCache.set(filePath, gz)
    }

    const ext = path.extname(filePath).toLowerCase()
    const mime = ext === '.js' ? 'application/javascript; charset=utf-8'
      : ext === '.css' ? 'text/css; charset=utf-8'
      : ext === '.html' ? 'text/html; charset=utf-8'
      : ext === '.json' ? 'application/json; charset=utf-8'
      : ext === '.svg' ? 'image/svg+xml'
      : 'text/plain; charset=utf-8'

    res.setHeader('Content-Type', mime)
    res.setHeader('Content-Encoding', 'gzip')
    res.setHeader('Vary', 'Accept-Encoding')
    res.setHeader('Content-Length', gz.compressed.length)
    if (isImmutableAsset) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
    } else if (ext === '.html') {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate')
    } else {
      res.setHeader('Cache-Control', 'public, max-age=86400')
    }
    return res.send(gz.compressed)
  } catch {
    return next()
  }
})

app.use('/assets', express.static(path.resolve('dist/assets'), { maxAge: '1y', immutable: true }))

app.use(express.static('dist', {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html') || filePath.endsWith('sw.js')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate')
      res.setHeader('Pragma', 'no-cache')
      res.setHeader('Expires', '0')
    } else if (filePath.endsWith('.webmanifest')) {
      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8')
      res.setHeader('Cache-Control', 'public, max-age=3600')
    }
  }
}))

// SPA Fallback: Serve index.html for all client-side routes, while preserving 404 for missing static assets/APIs
app.get('*', (req, res) => {
  if (
    req.path.startsWith('/assets/') ||
    req.path.startsWith('/api/') ||
    req.path.startsWith('/fotos/') ||
    req.path.startsWith('/rest/') ||
    req.path === '/sw.js' ||
    req.path === '/manifest.webmanifest'
  ) {
    return res.status(404).json({ error: 'Not found' })
  }
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate')
  res.setHeader('Pragma', 'no-cache')
  res.setHeader('Expires', '0')
  res.sendFile(path.resolve('dist/index.html'))
})

// Express Error Handling Middleware to catch aborted requests gracefully
app.use((err, req, res, next) => {
  if (err && (err.type === 'request.aborted' || err.code === 'ECONNABORTED' || err.message?.includes('aborted'))) {
    // Client aborted request before completion; ignore gracefully without logging noise
    return
  }
  if (err) {
    console.error('Express error:', err.message || err)
    if (!res.headersSent) {
      res.status(err.status || 500).json({ error: err.message || 'Internal Server Error' })
    }
  } else {
    next()
  }
})

const PORT = process.env.PORT || 3000
app.listen(PORT, () => console.log(`Server running on port ${PORT}`))
