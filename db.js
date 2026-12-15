import pg from 'pg';
import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';

// Parse Postgres bigint (int8) as JS number to avoid string/number ID mismatches
pg.types.setTypeParser(pg.types.builtins.INT8, (val) => parseInt(val, 10));
// Parse Postgres numeric as JS float
pg.types.setTypeParser(pg.types.builtins.NUMERIC, (val) => parseFloat(val));

const SYNC_BOOT_TS = Date.now();
const tableWriteVersions = {
  pedidos: SYNC_BOOT_TS,
  financeiro: SYNC_BOOT_TS,
  usuarios: SYNC_BOOT_TS,
  produtos: SYNC_BOOT_TS,
  despesas: SYNC_BOOT_TS,
  rotas_contatos: SYNC_BOOT_TS,
  rotas_edits: SYNC_BOOT_TS,
  pedidos_deletados: SYNC_BOOT_TS,
  jornadas_entrega: SYNC_BOOT_TS
};

function bumpTableVersion(table) {
  if (!table) return;
  tableWriteVersions[table] = Date.now() + Math.random();
}

function stripHeavyOrderPhotos(row) {
  if (!row || !row.data || typeof row.data !== 'object') return row;
  const d = row.data;
  const hasHeavyId = typeof d.identityPhoto === 'string' && d.identityPhoto.startsWith('data:') && d.identityPhoto.length > 500;
  const hasHeavyAddr = typeof d.addressProof === 'string' && d.addressProof.startsWith('data:') && d.addressProof.length > 500;
  if (!hasHeavyId && !hasHeavyAddr) return row;
  return {
    ...row,
    data: {
      ...d,
      ...(hasHeavyId ? { identityPhoto: '__lazy_photo__' } : {}),
      ...(hasHeavyAddr ? { addressProof: '__lazy_photo__' } : {})
    }
  };
}

export async function getSyncStatus() {
  try {
    const res = await pool.query(`
      SELECT
        (SELECT COUNT(*)::text || ':' || COALESCE(MAX(created_at)::text, '') FROM pedidos) AS pedidos_db,
        (SELECT COUNT(*)::text || ':' || COALESCE(MAX(created_at)::text, '') FROM usuarios) AS usuarios_db,
        (SELECT COUNT(*)::text || ':' || COALESCE(MAX(updated_at)::text, '') FROM produtos) AS produtos_db,
        (SELECT COUNT(*)::text FROM financeiro) AS financeiro_db,
        (SELECT COUNT(*)::text FROM despesas) AS despesas_db,
        (SELECT COUNT(*)::text FROM rotas_contatos) AS rotas_contatos_db,
        (SELECT COUNT(*)::text FROM rotas_edits) AS rotas_edits_db,
        (SELECT COUNT(*)::text FROM pedidos_deletados) AS pedidos_deletados_db
    `);
    const r = res.rows[0] || {};
    const tables = {
      pedidos: `${r.pedidos_db || ''}|${tableWriteVersions.pedidos}`,
      usuarios: `${r.usuarios_db || ''}|${tableWriteVersions.usuarios}`,
      produtos: `${r.produtos_db || ''}|${tableWriteVersions.produtos}`,
      financeiro: `${r.financeiro_db || ''}|${tableWriteVersions.financeiro}`,
      despesas: `${r.despesas_db || ''}|${tableWriteVersions.despesas}`,
      rotas_contatos: `${r.rotas_contatos_db || ''}|${tableWriteVersions.rotas_contatos}`,
      rotas_edits: `${r.rotas_edits_db || ''}|${tableWriteVersions.rotas_edits}`,
      pedidos_deletados: `${r.pedidos_deletados_db || ''}|${tableWriteVersions.pedidos_deletados}`
    };
    return {
      version: Object.values(tables).join(';'),
      tables,
      serverNow: new Date().toISOString()
    };
  } catch (err) {
    console.warn('getSyncStatus error:', err.message);
    return {
      version: String(Date.now()),
      tables: {}
    };
  }
}

const connectionString = process.env.DATABASE_URL || 'postgres://postgres:Sa03146555!@plug_sales_dispatch_app_thsm_distribuidora_postgress:5432/plug_sales_dispatch_app?sslmode=disable';

export const pool = new pg.Pool({
  connectionString
});

export async function initDb() {
  console.log('Initializing Postgres database...');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    // Create pgcrypto and uuid-ossp to ensure gen_random_uuid is available
    await client.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
    await client.query('CREATE EXTENSION IF NOT EXISTS "pgcrypto"');

    // 1. USUARIOS
    await client.query(`
      CREATE TABLE IF NOT EXISTS usuarios (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        telefone text UNIQUE NOT NULL,
        nome text NOT NULL,
        email text DEFAULT '',
        endereco jsonb DEFAULT '{}'::jsonb,
        created_at timestamptz DEFAULT now()
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS idx_usuarios_telefone ON usuarios(telefone)');
    await client.query('CREATE INDEX IF NOT EXISTS idx_usuarios_created_at ON usuarios(created_at DESC)');

    // 2. PEDIDOS
    await client.query(`
      CREATE TABLE IF NOT EXISTS pedidos (
        id bigint PRIMARY KEY,
        user_id uuid REFERENCES usuarios(id) ON DELETE SET NULL,
        status text NOT NULL DEFAULT 'pendente',
        created_at timestamptz DEFAULT now(),
        data jsonb NOT NULL DEFAULT '{}'::jsonb
      )
    `);
    
    // Indices for PEDIDOS
    await client.query('CREATE INDEX IF NOT EXISTS idx_pedidos_user_id ON pedidos(user_id)');
    await client.query('CREATE INDEX IF NOT EXISTS idx_pedidos_status ON pedidos(status)');
    await client.query('CREATE INDEX IF NOT EXISTS idx_pedidos_created_at ON pedidos(created_at DESC)');
    await client.query('ALTER TABLE pedidos ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now()');
    await client.query('CREATE INDEX IF NOT EXISTS idx_pedidos_updated_at ON pedidos(updated_at DESC)');
    await client.query('ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now()');
    await client.query('CREATE INDEX IF NOT EXISTS idx_usuarios_updated_at ON usuarios(updated_at DESC)');

    // 2b. PEDIDOS DELETADOS (Tombstone Tracking Table: prevents deleted orders from ever resurrecting)
    await client.query(`
      CREATE TABLE IF NOT EXISTS pedidos_deletados (
        id bigint PRIMARY KEY,
        created_at timestamptz DEFAULT now(),
        deleted_at timestamptz DEFAULT now()
      )
    `);
    try {
      await client.query('ALTER TABLE pedidos_deletados ADD COLUMN IF NOT EXISTS deleted_at timestamptz DEFAULT now()');
    } catch {}
    await client.query('CREATE INDEX IF NOT EXISTS idx_pedidos_deletados_id ON pedidos_deletados(id)');

    // 3. FINANCEIRO
    await client.query(`
      CREATE TABLE IF NOT EXISTS financeiro (
        id text PRIMARY KEY,
        order_id bigint NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
        data jsonb NOT NULL DEFAULT '{}'::jsonb,
        status text DEFAULT 'pendente',
        created_at timestamptz DEFAULT now()
      )
    `);
    await client.query('ALTER TABLE financeiro ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now()');
    
    // Indices for FINANCEIRO
    await client.query('CREATE INDEX IF NOT EXISTS idx_financeiro_order_id ON financeiro(order_id)');
    await client.query('CREATE INDEX IF NOT EXISTS idx_financeiro_status ON financeiro(status)');
    await client.query('CREATE INDEX IF NOT EXISTS idx_financeiro_created_at ON financeiro(created_at DESC)');
    await client.query('ALTER TABLE financeiro ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now()');
    await client.query('CREATE INDEX IF NOT EXISTS idx_financeiro_updated_at ON financeiro(updated_at DESC)');

    // 4. ROTAS_CONTATOS
    await client.query(`
      CREATE TABLE IF NOT EXISTS rotas_contatos (
        id serial PRIMARY KEY,
        rota text,
        cidade text,
        push_name text,
        remote_jid text,
        profile_picture text,
        created_at timestamptz DEFAULT now()
      )
    `);

    // 4b. ROTAS_EDITS
    await client.query(`
      CREATE TABLE IF NOT EXISTS rotas_edits (
        id bigint PRIMARY KEY,
        rota text NOT NULL DEFAULT '',
        acao text NOT NULL DEFAULT 'adicionar',
        contato jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz DEFAULT now()
      )
    `);

    // 5. PRODUTOS
    await client.query(`
      CREATE TABLE IF NOT EXISTS produtos (
        id bigint PRIMARY KEY,
        nome text DEFAULT '',
        descricao text DEFAULT '',
        preco numeric(12,2),
        preco_custo numeric(12,2),
        estoque integer,
        imagem text,
        categoria text,
        variantes jsonb DEFAULT '{}'::jsonb,
        "semDevolucao" boolean DEFAULT false,
        deleted boolean DEFAULT false,
        updated_at timestamptz DEFAULT now()
      )
    `);

    // Safely check if column semdevolucao exists before altering to avoid aborting postgres transaction
    const colCheck = await client.query(`
      SELECT column_name FROM information_schema.columns 
      WHERE table_name = 'produtos' AND column_name = 'semdevolucao'
    `);
    if (colCheck.rows && colCheck.rows.length > 0) {
      await client.query('ALTER TABLE produtos RENAME COLUMN semdevolucao TO "semDevolucao"');
      console.log('Renamed column semdevolucao to "semDevolucao" case-sensitive.');
    }

    // 5b. DESPESAS
    await client.query(`
      CREATE TABLE IF NOT EXISTS despesas (
        id bigint PRIMARY KEY,
        status text DEFAULT 'pendente',
        data jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz DEFAULT now()
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS idx_despesas_status ON despesas(status)');
    await client.query('ALTER TABLE despesas ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now()');
    await client.query('CREATE INDEX IF NOT EXISTS idx_despesas_updated_at ON despesas(updated_at DESC)');

    // 6. LOGIN TOKENS
    await client.query(`
      CREATE TABLE IF NOT EXISTS login_tokens (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        telefone text NOT NULL,
        token text UNIQUE NOT NULL,
        expires_at timestamptz NOT NULL,
        used boolean DEFAULT false,
        created_at timestamptz DEFAULT now()
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS idx_login_tokens_token ON login_tokens(token)');
    await client.query('CREATE INDEX IF NOT EXISTS idx_login_tokens_expires ON login_tokens(expires_at)');

    // 7. LEADS
    await client.query(`
      CREATE TABLE IF NOT EXISTS leads (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        nome text NOT NULL,
        telefone text UNIQUE NOT NULL,
        email text DEFAULT '',
        endereco jsonb DEFAULT '{}'::jsonb,
        created_at timestamptz DEFAULT now()
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS idx_leads_telefone ON leads(telefone)');
    await client.query('CREATE INDEX IF NOT EXISTS idx_leads_created_at ON leads(created_at DESC)');

    // 8. PRODUTOS DELETADOS (Tombstone Tracking Table)
    await client.query(`
      CREATE TABLE IF NOT EXISTS produtos_deletados (
        id bigint PRIMARY KEY,
        created_at timestamptz DEFAULT now()
      )
    `);

    // Migration: Move existing null/deleted products to produtos_deletados and clean them up
    await client.query(`
      INSERT INTO produtos_deletados (id)
      SELECT id FROM produtos WHERE deleted = true OR nome IS NULL OR nome = ''
      ON CONFLICT (id) DO NOTHING
    `);

    await client.query(`
      DELETE FROM produtos WHERE deleted = true OR nome IS NULL OR nome = ''
    `);

    // 9. FLUXO_WHATSAPP
    await client.query(`
      CREATE TABLE IF NOT EXISTS fluxo_whatsapp (
        id bigint PRIMARY KEY,
        telefone text,
        fluxo text,
        etapa text,
        ultima_pergunta text,
        concluido boolean DEFAULT false,
        dados jsonb DEFAULT '{}'::jsonb,
        criado_em timestamptz,
        atualizado_em timestamptz,
        ultima_interacao timestamptz
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS idx_fluxo_whatsapp_telefone ON fluxo_whatsapp(telefone)');

    await importFluxoWhatsappCsv(client);

    // RLS: disable RLS since this is a trusted backend
    await client.query('ALTER TABLE usuarios DISABLE ROW LEVEL SECURITY');
    await client.query('ALTER TABLE pedidos DISABLE ROW LEVEL SECURITY');
    await client.query('ALTER TABLE financeiro DISABLE ROW LEVEL SECURITY');
    await client.query('ALTER TABLE rotas_contatos DISABLE ROW LEVEL SECURITY');
    await client.query('ALTER TABLE rotas_edits DISABLE ROW LEVEL SECURITY');
    await client.query('ALTER TABLE produtos DISABLE ROW LEVEL SECURITY');
    await client.query('ALTER TABLE despesas DISABLE ROW LEVEL SECURITY');
    await client.query('ALTER TABLE login_tokens DISABLE ROW LEVEL SECURITY');
    await client.query('ALTER TABLE leads DISABLE ROW LEVEL SECURITY');
    await client.query('ALTER TABLE pedidos_deletados DISABLE ROW LEVEL SECURITY');

    // 10. JORNADAS_ENTREGA (Central de Rotas & Entregas)
    await client.query(`
      CREATE TABLE IF NOT EXISTS jornadas_entrega (
        id text PRIMARY KEY,
        data text NOT NULL,
        status text NOT NULL DEFAULT 'aberta',
        operador text NOT NULL DEFAULT '',
        veiculo text DEFAULT '',
        km_inicial numeric DEFAULT 0,
        km_final numeric,
        combustivel_inicial text DEFAULT 'cheio',
        iniciou_em timestamptz DEFAULT now(),
        finalizou_em timestamptz,
        observacao_inicial text DEFAULT '',
        observacao_final text DEFAULT '',
        pedidos_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
        paradas jsonb NOT NULL DEFAULT '[]'::jsonb,
        despesas_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
        resumo_fechamento jsonb DEFAULT '{}'::jsonb,
        created_at timestamptz DEFAULT now(),
        updated_at timestamptz DEFAULT now()
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS idx_jornadas_entrega_status ON jornadas_entrega(status)');
    await client.query('CREATE INDEX IF NOT EXISTS idx_jornadas_entrega_data ON jornadas_entrega(data DESC)');
    await client.query('ALTER TABLE jornadas_entrega DISABLE ROW LEVEL SECURITY');

    // Create Functions
    await client.query(`
      CREATE OR REPLACE FUNCTION admin_delete_order(ord_id bigint)
      RETURNS void
      AS $$
      BEGIN
        INSERT INTO pedidos_deletados (id) VALUES (ord_id) ON CONFLICT (id) DO NOTHING;
        DELETE FROM financeiro WHERE order_id = ord_id;
        DELETE FROM pedidos WHERE id = ord_id;
      END;
      $$ LANGUAGE plpgsql;
    `);

    await client.query(`
      CREATE OR REPLACE FUNCTION admin_delete_user(user_phone text)
      RETURNS text
      AS $$
      DECLARE
        uid uuid;
      BEGIN
        SELECT id INTO uid FROM usuarios WHERE telefone = user_phone;
        IF uid IS NULL THEN RETURN 'Usuario nao encontrado'; END IF;
        INSERT INTO pedidos_deletados (id)
        SELECT id FROM pedidos WHERE user_id = uid
        ON CONFLICT (id) DO NOTHING;
        DELETE FROM financeiro WHERE order_id IN (SELECT id FROM pedidos WHERE user_id = uid);
        DELETE FROM pedidos WHERE user_id = uid;
        DELETE FROM usuarios WHERE id = uid;
        RETURN 'ok';
      END;
      $$ LANGUAGE plpgsql;
    `);

    await client.query(`
      CREATE OR REPLACE FUNCTION admin_delete_products(product_ids bigint[])
      RETURNS void
      AS $$
      BEGIN
        DELETE FROM produtos WHERE id = ANY(product_ids);
        INSERT INTO produtos_deletados (id)
        SELECT DISTINCT id FROM unnest(product_ids) AS t(id)
        ON CONFLICT (id) DO NOTHING;
      END;
      $$ LANGUAGE plpgsql;
    `);

    await client.query(`
      CREATE OR REPLACE FUNCTION sync_rotas_contatos(data jsonb)
      RETURNS void AS $$
      BEGIN
        DELETE FROM rotas_contatos;
        INSERT INTO rotas_contatos (rota, cidade, push_name, remote_jid, profile_picture)
        SELECT
          (item->>'rota')::text,
          (item->>'cidade')::text,
          (item->>'pushName')::text,
          (item->>'remoteJid')::text,
          (item->>'profilePicture')::text
        FROM jsonb_array_elements(data) AS item;
      END;
      $$ LANGUAGE plpgsql;
    `);

    // 8. Normalizar caminhos de imagem locais
    await client.query(`
      UPDATE produtos 
      SET imagem = '/fotos/' || regexp_replace(imagem, '^.*/', '') 
      WHERE imagem LIKE '%minharota.net%'
    `);

    await client.query('COMMIT');
    console.log('Database schema checked/created successfully.');
    await normalizeUserPhones(client);
    await reconcileOrdersUsersDb(client);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Failed to initialize database schema:', err.message);
  } finally {
    client.release();
  }
}

export function cleanAndNormalizePhone(phone) {
  if (!phone) return ''
  let digits = String(phone).replace(/\D/g, '')
  if (!digits) return ''

  // 1. Remove repeticoes anomalas de 55 no inicio (ex: 5555...)
  while (digits.startsWith('5555')) {
    digits = digits.slice(2)
  }
  // 2. Se tiver mais de 11 digitos e comecar com 55, remove o DDI 55
  while (digits.startsWith('55') && digits.length > 11) {
    digits = digits.slice(2)
  }
  // 3. Caso especial: se tem 11 digitos comecando com 55 e em seguida um DDD valido (11 a 99) + 9
  if (digits.length === 11 && digits.startsWith('55')) {
    const nextDdd = parseInt(digits.slice(2, 4), 10)
    if (nextDdd >= 11 && nextDdd <= 99 && digits.slice(4, 5) === '9') {
      digits = digits.slice(2)
    }
  }
  // 4. Se tiver 10 digitos (DDD + 8 digitos de celular), insere o '9' obrigatorio
  if (digits.length === 10) {
    digits = digits.slice(0, 2) + '9' + digits.slice(2)
  }
  // 5. Retorna SEMPRE com o DDI '55'
  return digits.startsWith('55') ? digits : '55' + digits
}

export async function normalizeUserPhones(clientOrPool = pool) {
  console.log('Normalizing and deduplicating user phone numbers...');
  try {
    const { rows: users } = await clientOrPool.query('SELECT id, telefone, nome, email, endereco FROM usuarios');
    const toDelete = [];
    const toUpdatePhone = [];
    const phoneToUser = new Map();
    const cpfToUser = new Map();
    const prefixToUser = new Map();

    const cleanCpf = (u) => {
      const c = (u.endereco?.cpf || u.cpf || '').replace(/\D/g, '');
      return c.length === 11 ? c : '';
    };

    // Prioriza usuarios validos (sem 5555 e com telefone completo de 13 digitos)
    const sortedUsers = [...users].sort((a, b) => {
      const aIsAnomaly = String(a.telefone || '').startsWith('5555');
      const bIsAnomaly = String(b.telefone || '').startsWith('5555');
      if (aIsAnomaly && !bIsAnomaly) return 1;
      if (!aIsAnomaly && bIsAnomaly) return -1;
      return (b.telefone || '').length - (a.telefone || '').length;
    });

    for (const user of sortedUsers) {
      const originalPhone = String(user.telefone || '');
      const isAnomaly5555 = originalPhone.startsWith('5555');
      const normalized = cleanAndNormalizePhone(originalPhone);
      if (!normalized) continue;

      const userCpf = cleanCpf(user);

      // 1. Tenta correspondencia exata por telefone normalizado
      let existingUser = phoneToUser.get(normalized);

      // 2. Se o telefone era anomalo (5555...) ou truncado, tenta encontrar o usuario original
      if (!existingUser && (isAnomaly5555 || normalized.length < 13)) {
        if (userCpf && cpfToUser.has(userCpf)) {
          existingUser = cpfToUser.get(userCpf);
        } else if (normalized.length >= 11) {
          const prefix = normalized.slice(0, 11);
          if (prefixToUser.has(prefix)) {
            existingUser = prefixToUser.get(prefix);
          }
        }
      }

      if (existingUser && existingUser.id !== user.id) {
        // Move pedidos do usuario duplicado para o usuario principal
        await clientOrPool.query('UPDATE pedidos SET user_id = $1 WHERE user_id = $2', [existingUser.id, user.id]);
        toDelete.push(user.id);
      } else {
        phoneToUser.set(normalized, user);
        if (userCpf) cpfToUser.set(userCpf, user);
        if (normalized.length === 13) {
          prefixToUser.set(normalized.slice(0, 11), user);
        }
        if (originalPhone !== normalized) {
          toUpdatePhone.push({ id: user.id, normalized });
        }
      }
    }

    if (toDelete.length > 0) {
      await clientOrPool.query('DELETE FROM usuarios WHERE id = ANY($1)', [toDelete]);
      console.log(`Deduplication: Deleted ${toDelete.length} duplicate user records created by phone corruption.`);
    }

    for (const item of toUpdatePhone) {
      try {
        await clientOrPool.query('UPDATE usuarios SET telefone = $1 WHERE id = $2', [item.normalized, item.id]);
      } catch (e) {
        console.warn(`Could not update phone for user ${item.id}:`, e.message);
      }
    }
    if (toUpdatePhone.length > 0) {
      console.log(`Normalization: Updated ${toUpdatePhone.length} user phones with 55 and clean DDD format.`);
    }
  } catch (err) {
    console.error('Failed to normalize user phones:', err.message);
  }
}

export async function reconcileOrdersUsersDb(clientOrPool = pool) {
  console.log('Reconciling orders without user_id with users table...');
  try {
    await normalizeUserPhones(clientOrPool);
    const { rows: ordersWithoutUser } = await clientOrPool.query(`
      SELECT id, data FROM pedidos WHERE user_id IS NULL
    `);

    if (!ordersWithoutUser || ordersWithoutUser.length === 0) {
      console.log('No orders missing user_id found.');
      return { totalSemId: 0, vinculados: 0, novosUsuarios: 0, pedidosAtualizados: 0 };
    }

    const { rows: allUsers } = await clientOrPool.query('SELECT id, telefone FROM usuarios');
    const phoneToUser = new Map();
    for (const u of allUsers) {
      const p = cleanAndNormalizePhone(u.telefone);
      if (p) phoneToUser.set(p, u);
    }

    let vinculados = 0;
    let novosUsuarios = 0;
    let pedidosAtualizados = 0;

    for (const ord of ordersWithoutUser) {
      const d = ord.data || {};
      const rawTel = d.customer?.telefone || d.telefone || d.phone || d.whatsapp;
      const normTel = cleanAndNormalizePhone(rawTel);

      if (!normTel) continue;

      let user = phoneToUser.get(normTel);
      if (!user) {
        // Create user in usuarios table
        const nome = (d.customer?.nome || d.nome || 'Cliente').trim();
        const endereco = d.customer?.endereco || d.endereco || {};
        const cpf = d.customer?.cpf || d.cpf || endereco.cpf || '';
        const email = d.customer?.email || d.email || '';

        const fullEndereco = {
          ...endereco,
          cpf,
          origem: 'Importado de Pedido'
        };

        const insertUserRes = await clientOrPool.query(`
          INSERT INTO usuarios (telefone, nome, email, endereco)
          VALUES ($1, $2, $3, $4)
          ON CONFLICT (telefone) DO UPDATE SET
            nome = CASE WHEN usuarios.nome = '' OR usuarios.nome = 'Cliente' THEN EXCLUDED.nome ELSE usuarios.nome END
          RETURNING id, telefone
        `, [normTel, nome, email, JSON.stringify(fullEndereco)]);

        if (insertUserRes.rows && insertUserRes.rows.length > 0) {
          user = insertUserRes.rows[0];
          phoneToUser.set(normTel, user);
          novosUsuarios++;
        }
      } else {
        vinculados++;
      }

      if (user && user.id) {
        const updatedData = {
          ...d,
          user_id: user.id,
          customer: {
            ...(d.customer || {}),
            user_id: user.id
          }
        };

        await clientOrPool.query(`
          UPDATE pedidos
          SET user_id = $1, data = $2
          WHERE id = $3
        `, [user.id, JSON.stringify(updatedData), ord.id]);

        pedidosAtualizados++;
      }
    }

    console.log(`Reconciliation complete: ${pedidosAtualizados} orders reconciled (${vinculados} existing users, ${novosUsuarios} new users created).`);
    return {
      totalSemId: ordersWithoutUser.length,
      vinculados,
      novosUsuarios,
      pedidosAtualizados
    };
  } catch (err) {
    console.error('Failed to reconcile orders with users:', err.message);
    return { error: err.message };
  }
}

export async function executeQuery(queryDesc) {
  const { action, table, args, filters, orders, range, single, maybeSingle, count, head, name } = queryDesc;
  
  if (action === 'rpc') {
    const paramNames = Object.keys(args || {});
    const paramPlaceholders = paramNames.map((k, i) => `"${k}" => $${i + 1}`);
    const paramValues = paramNames.map(k => args[k]);
    const sql = `SELECT * FROM "${name}"(${paramPlaceholders.join(', ')})`;
    try {
      const res = await pool.query(sql, paramValues);
      let data = res.rows;
      if (res.rows.length === 1 && Object.keys(res.rows[0]).length === 1) {
        data = Object.values(res.rows[0])[0];
      }
      if (name === 'admin_delete_order') {
        bumpTableVersion('pedidos');
        bumpTableVersion('financeiro');
        bumpTableVersion('pedidos_deletados');
      } else if (name === 'admin_delete_user') {
        bumpTableVersion('usuarios');
        bumpTableVersion('pedidos');
      } else if (name === 'admin_delete_products') {
        bumpTableVersion('produtos');
      }
      return { data, error: null };
    } catch (err) {
      console.error(`RPC error for ${name}:`, err.message);
      return { data: null, error: { message: err.message } };
    }
  }

  const formatColumn = (col) => {
    if (col.includes('->') || col.includes('->>')) {
      const match = col.match(/^([a-zA-Z0-9_]+)(.*)$/);
      if (match) {
        const base = match[1];
        const rest = match[2];
        const formattedRest = rest
          .replace(/->>([a-zA-Z0-9_]+)/g, "->>'$1'")
          .replace(/->([a-zA-Z0-9_]+)/g, "->'$1'");
        return `"${base}"${formattedRest}`;
      }
    }
    return `"${col}"`;
  };

  const values = [];
  const whereConds = [];

  const parseOrFilter = (orValue) => {
    const parts = orValue.split(',');
    const conds = [];
    for (const part of parts) {
      const match = part.match(/^([^.]+)\.([^.]+)\.(.*)$/);
      if (match) {
        const col = formatColumn(match[1]);
        const op = match[2];
        const val = match[3];
        if (op === 'eq') {
          values.push(val);
          conds.push(`${col} = $${values.length}`);
        } else if (op === 'ilike') {
          values.push(val);
          conds.push(`${col} ILIKE $${values.length}`);
        } else if (op === 'in') {
          const cleanVal = val.replace(/^\((.*)\)$/, '$1');
          const arrayVals = cleanVal.split('|');
          values.push(arrayVals);
          conds.push(`${col} = ANY($${values.length})`);
        }
      }
    }
    return conds.length ? `(${conds.join(' OR ')})` : null;
  };

  if (filters && filters.length > 0) {
    for (const f of filters) {
      if (f.type === 'eq') {
        const col = formatColumn(f.column);
        values.push(f.value);
        whereConds.push(`${col} = $${values.length}`);
      } else if (f.type === 'in') {
        const col = formatColumn(f.column);
        values.push(f.value);
        whereConds.push(`${col} = ANY($${values.length})`);
      } else if (f.type === 'ilike') {
        const col = formatColumn(f.column);
        values.push(f.value);
        whereConds.push(`${col} ILIKE $${values.length}`);
      } else if (f.type === 'gte') {
        const col = formatColumn(f.column);
        values.push(f.value);
        whereConds.push(`${col} >= $${values.length}`);
      } else if (f.type === 'gt') {
        const col = formatColumn(f.column);
        values.push(f.value);
        whereConds.push(`${col} > $${values.length}`);
      } else if (f.type === 'or') {
        const orSql = parseOrFilter(f.value);
        if (orSql) whereConds.push(orSql);
      }
    }
  }

  const whereClause = whereConds.length ? `WHERE ${whereConds.join(' AND ')}` : '';

  try {
    if (action === 'select') {
      let selectCols = '*';
      if (args && args !== '*') {
        selectCols = args.split(',').map(c => formatColumn(c.trim())).join(', ');
      }

      let orderClause = '';
      if (orders && orders.length > 0) {
        const ords = orders.map(o => `${formatColumn(o.column)} ${o.ascending ? 'ASC' : 'DESC'}`);
        orderClause = `ORDER BY ${ords.join(', ')}`;
      }

      let limitOffsetClause = '';
      if (range) {
        const limit = range.to - range.from + 1;
        const offset = range.from;
        limitOffsetClause = `LIMIT ${limit} OFFSET ${offset}`;
      }

      let countVal = 0;
      if (count === 'exact') {
        const countSql = `SELECT COUNT(*) FROM "${table}" ${whereClause}`;
        const countRes = await pool.query(countSql, values);
        countVal = parseInt(countRes.rows[0].count, 10);
      }

      if (head) {
        return { data: [], count: countVal, error: null };
      }

      if (table === 'produtos') {
        const unionSql = `
          SELECT id, nome, descricao, preco, preco_custo, estoque, imagem, categoria, variantes, "semDevolucao", updated_at, false AS deleted
          FROM "produtos" ${whereClause}
          UNION ALL
          SELECT id, NULL::text, NULL::text, NULL::numeric, NULL::numeric, NULL::integer, NULL::text, NULL::text, NULL::jsonb, NULL::boolean, NULL::timestamptz, true AS deleted
          FROM "produtos_deletados"
          ${orderClause} ${limitOffsetClause}
        `;
        const res = await pool.query(unionSql, values);
        let data = res.rows;
        if (single) {
          if (data.length === 0) return { data: null, error: { message: 'Row not found' } };
          data = data[0];
        } else if (maybeSingle) {
          data = data.length > 0 ? data[0] : null;
        }
        return { data, count: data.length, error: null };
      }

      const sql = `SELECT ${selectCols} FROM "${table}" ${whereClause} ${orderClause} ${limitOffsetClause}`;
      let res;
      try {
        res = await pool.query(sql, values);
      } catch (selectErr) {
        if (selectErr.code === '42703' && orderClause) {
          console.warn(`[db] Retrying SELECT on "${table}" without ORDER BY due to missing column: ${selectErr.message}`);
          const fallbackSql = `SELECT ${selectCols} FROM "${table}" ${whereClause} ${limitOffsetClause}`;
          res = await pool.query(fallbackSql, values);
        } else {
          throw selectErr;
        }
      }
      let data = res.rows;
      if (table === 'pedidos' && !single && !maybeSingle && !(filters || []).some(f => f.column === 'id')) {
        data = data.map(stripHeavyOrderPhotos);
      }
      if (single) {
        if (data.length === 0) {
          return { data: null, error: { message: 'Row not found' } };
        }
        data = data[0];
      } else if (maybeSingle) {
        data = data.length > 0 ? data[0] : null;
      }

      return { data, count: countVal, error: null };
    }

    if (action !== 'select') {
      bumpTableVersion(table);
    }

    if (action === 'insert') {
      const isArray = Array.isArray(args);
      let rows = isArray ? args : [args];
      if (rows.length === 0) {
        return { data: isArray ? [] : null, error: null };
      }

      if (table === 'pedidos') {
        const orderIds = rows.map(r => r.id).filter(Boolean);
        if (orderIds.length > 0) {
          try {
            const { rows: delRows } = await pool.query(
              `SELECT id FROM pedidos_deletados WHERE id = ANY($1::bigint[])`,
              [orderIds]
            );
            if (delRows && delRows.length > 0) {
              const delSet = new Set(delRows.map(r => String(r.id)));
              rows = rows.filter(r => !delSet.has(String(r.id)));
              if (rows.length === 0) {
                return { data: isArray ? [] : null, error: null };
              }
            }
          } catch (e) {
            console.error('Error checking pedidos_deletados on insert:', e.message);
          }
        }
      }

      const keys = Object.keys(rows[0]);
      const colsStr = keys.map(k => `"${k}"`).join(', ');

      const valuePlaceholders = [];
      for (const row of rows) {
        const placeholders = [];
        for (const key of keys) {
          let val = row[key];
          if (typeof val === 'object' && val !== null) {
            val = JSON.stringify(val);
          }
          values.push(val);
          placeholders.push(`$${values.length}`);
        }
        valuePlaceholders.push(`(${placeholders.join(', ')})`);
      }

      const sql = `INSERT INTO "${table}" (${colsStr}) VALUES ${valuePlaceholders.join(', ')} RETURNING *`;
      const res = await pool.query(sql, values);
      const data = isArray ? res.rows : res.rows[0];
      return { data, error: null };
    }

    if (action === 'upsert') {
      let inputValues = args.values;
      const options = args.options || {};
      const isArray = Array.isArray(inputValues);
      let rows = isArray ? inputValues : [inputValues];
      if (rows.length === 0) {
        return { data: isArray ? [] : null, error: null };
      }

      if (table === 'financeiro') {
        const orderIds = [...new Set(rows.map(r => r.order_id || r.orderId).filter(Boolean))];
        if (orderIds.length > 0) {
          try {
            const existingOrders = await pool.query(`SELECT id FROM pedidos WHERE id = ANY($1::bigint[])`, [orderIds]);
            const validSet = new Set(existingOrders.rows.map(r => String(r.id)));
            rows = rows.filter(r => {
              const oid = r.order_id || r.orderId;
              return !oid || validSet.has(String(oid));
            });
            if (rows.length === 0) {
              return { data: isArray ? [] : null, error: null };
            }
          } catch (e) {
            console.error('Error validating financeiro order_ids:', e.message);
          }
        }
      }

      if (table === 'pedidos') {
        const orderIds = rows.map(r => r.id).filter(Boolean);
        if (orderIds.length > 0) {
          try {
            const { rows: delRows } = await pool.query(
              `SELECT id FROM pedidos_deletados WHERE id = ANY($1::bigint[])`,
              [orderIds]
            );
            if (delRows && delRows.length > 0) {
              const delSet = new Set(delRows.map(r => String(r.id)));
              rows = rows.filter(r => !delSet.has(String(r.id)));
              if (rows.length === 0) {
                return { data: isArray ? [] : null, error: null };
              }
            }
          } catch (e) {
            console.error('Error checking pedidos_deletados on upsert:', e.message);
          }
        }

        const userIds = [...new Set(rows.map(r => r.user_id).filter(Boolean))];
        if (userIds.length > 0) {
          try {
            const existingUsers = await pool.query(`SELECT id FROM usuarios WHERE id = ANY($1::uuid[])`, [userIds]);
            const validUserSet = new Set(existingUsers.rows.map(r => String(r.id)));
            rows = rows.map(r => r.user_id && !validUserSet.has(String(r.user_id)) ? { ...r, user_id: null } : r);
          } catch (e) {
            console.error('Error validating pedidos user_ids:', e.message);
          }
        }

        // Preserve existing base64 photos if client holds __lazy_photo__ placeholder
        const lazyIds = rows
          .filter(r => r?.data?.identityPhoto === '__lazy_photo__' || r?.data?.addressProof === '__lazy_photo__')
          .map(r => r.id)
          .filter(Boolean);
        if (lazyIds.length > 0) {
          try {
            const { rows: photoRows } = await pool.query(
              `SELECT id, data->>'identityPhoto' AS idp, data->>'addressProof' AS adp FROM pedidos WHERE id = ANY($1::bigint[])`,
              [lazyIds]
            );
            const photoMap = new Map(photoRows.map(pr => [String(pr.id), pr]));
            rows = rows.map(r => {
              const saved = photoMap.get(String(r.id));
              if (!saved || !r.data) return r;
              const nextData = { ...r.data };
              if (nextData.identityPhoto === '__lazy_photo__') nextData.identityPhoto = saved.idp || '';
              if (nextData.addressProof === '__lazy_photo__') nextData.addressProof = saved.adp || '';
              return { ...r, data: nextData };
            });
          } catch (e) {
            console.warn('Error preserving lazy photos on upsert:', e.message);
          }
        }
      }

      if (table === 'pedidos_deletados') {
        try {
          await pool.query('ALTER TABLE pedidos_deletados ADD COLUMN IF NOT EXISTS deleted_at timestamptz DEFAULT now()');
        } catch (e) {}
        // Tombstone table only requires id; sanitize to prevent schema mismatch errors
        rows = rows.map(r => ({ id: Number(r.id) }));
        if (!isArray) {
          inputValues = { id: Number(inputValues.id) };
        }
      }

      if (table === 'usuarios') {
        try {
          if (!isArray && inputValues.telefone) {
            inputValues.telefone = cleanAndNormalizePhone(inputValues.telefone);
            const normTel = inputValues.telefone;
            const rawTel = normTel.replace(/^55/, '');
            const { rows: existingRows } = await pool.query(
              'SELECT id, telefone FROM usuarios WHERE telefone = $1 OR telefone = $2 OR telefone = $3 LIMIT 1',
              [normTel, rawTel, '5555' + rawTel]
            );
            if (existingRows && existingRows.length > 0) {
              const canonicalId = existingRows[0].id;
              if (inputValues.id && String(inputValues.id) !== String(canonicalId)) {
                // Duplicate user resolution: re-link orders and remove duplicate record
                try {
                  await pool.query('UPDATE pedidos SET user_id = $1 WHERE user_id = $2', [canonicalId, inputValues.id]);
                  await pool.query('DELETE FROM usuarios WHERE id = $1', [inputValues.id]);
                } catch (relinkErr) {
                  console.warn('Could not re-link or delete duplicate user:', relinkErr.message);
                }
              }
              inputValues.id = canonicalId;
              inputValues.telefone = existingRows[0].telefone || normTel;
            }
          } else if (isArray) {
            for (const r of rows) {
              if (r.telefone) r.telefone = cleanAndNormalizePhone(r.telefone);
            }
          }
        } catch (e) {
          console.warn('usuarios upsert pre-check warning:', e.message);
        }
      }

      // Fast-path 1: Targeted UPDATE by primary key UUID "id" if present (prevents user cross-contamination)
      if (!isArray && inputValues.id && table !== 'pedidos' && table !== 'pedidos_deletados') {
        const updateKeys = Object.keys(inputValues).filter(k => k !== 'id' && k !== 'created_at');
        if (updateKeys.length > 0) {
          const updateValues = [];
          const setPhrases = updateKeys.map((k, i) => {
            let val = inputValues[k];
            if (typeof val === 'object' && val !== null) val = JSON.stringify(val);
            updateValues.push(val);
            return `"${k}" = $${i + 1}`;
          });
          updateValues.push(inputValues.id);
          const updateSql = `UPDATE "${table}" SET ${setPhrases.join(', ')} WHERE "id" = $${updateValues.length} RETURNING *;`;
          try {
            const updateRes = await pool.query(updateSql, updateValues);
            if (updateRes.rows && updateRes.rows.length > 0) {
              let data = updateRes.rows[0];
              if (single) data = Array.isArray(data) ? data[0] : data;
              return { data, error: null };
            }
          } catch (err) {
            if (table === 'usuarios' && err.message?.includes('usuarios_telefone_key')) {
              try {
                const normTel = cleanAndNormalizePhone(inputValues.telefone);
                const rawTel = normTel.replace(/^55/, '');
                const { rows: canon } = await pool.query(
                  'SELECT id, telefone FROM usuarios WHERE telefone = $1 OR telefone = $2 LIMIT 1',
                  [normTel, rawTel]
                );
                if (canon && canon.length > 0) {
                  const canonId = canon[0].id;
                  if (inputValues.id && String(inputValues.id) !== String(canonId)) {
                    await pool.query('UPDATE pedidos SET user_id = $1 WHERE user_id = $2', [canonId, inputValues.id]);
                    await pool.query('DELETE FROM usuarios WHERE id = $1', [inputValues.id]);
                  }
                  // Update canonical user profile EXCLUDING telefone to guarantee no unique constraint conflict
                  const updateProfileKeys = Object.keys(inputValues).filter(k => k !== 'id' && k !== 'created_at' && k !== 'telefone');
                  if (updateProfileKeys.length > 0) {
                    const profValues = [];
                    const profPhrases = updateProfileKeys.map((k, i) => {
                      let val = inputValues[k];
                      if (typeof val === 'object' && val !== null) val = JSON.stringify(val);
                      profValues.push(val);
                      return `"${k}" = $${i + 1}`;
                    });
                    profValues.push(canonId);
                    const profSql = `UPDATE "usuarios" SET ${profPhrases.join(', ')} WHERE "id" = $${profValues.length} RETURNING *;`;
                    const resProf = await pool.query(profSql, profValues);
                    if (resProf.rows && resProf.rows.length > 0) {
                      let data = resProf.rows[0];
                      if (single) data = Array.isArray(data) ? data[0] : data;
                      return { data, error: null };
                    }
                  } else {
                    return { data: single ? canon[0] : [canon[0]], error: null };
                  }
                }
              } catch (inner) {
                console.error('Failed to resolve usuarios_telefone_key conflict:', inner.message);
              }
            } else {
              console.error('Targeted UPDATE by ID error in upsert:', err.message);
            }
          }
        }
      }

      // Fast-path 2: Targeted UPDATE by single normalized phone number if id is not present
      if (!isArray && options.onConflict === 'telefone' && inputValues.telefone && !inputValues.id) {
        const normTel = cleanAndNormalizePhone(inputValues.telefone);
        const updateKeys = Object.keys(inputValues).filter(k => k !== 'telefone' && k !== 'id' && k !== 'created_at');
        if (updateKeys.length > 0) {
          const updateValues = [];
          const setPhrases = updateKeys.map((k, i) => {
            let val = inputValues[k];
            if (typeof val === 'object' && val !== null) val = JSON.stringify(val);
            updateValues.push(val);
            return `"${k}" = $${i + 1}`;
          });
          updateValues.push(normTel);
          const updateSql = `UPDATE "${table}" SET ${setPhrases.join(', ')} WHERE "telefone" = $${updateValues.length} RETURNING *;`;
          try {
            const updateRes = await pool.query(updateSql, updateValues);
            if (updateRes.rows && updateRes.rows.length > 0) {
              let data = updateRes.rows[0];
              if (single) data = Array.isArray(data) ? data[0] : data;
              return { data, error: null };
            }
          } catch (err) {
            console.error('Targeted UPDATE by phone error in upsert:', err.message);
          }
        }
      }


      const conflictCol = table === 'usuarios' ? 'telefone' : (options.onConflict || 'id');

      // Sort rows deterministically by conflictCol to guarantee identical row-lock acquisition order and prevent deadlocks
      if (rows.length > 1) {
        rows.sort((a, b) => {
          const va = String(a[conflictCol] ?? '');
          const vb = String(b[conflictCol] ?? '');
          return va.localeCompare(vb);
        });
      }

      const TABLES_WITH_UPDATED_AT = new Set(['pedidos', 'financeiro', 'usuarios', 'despesas', 'produtos', 'jornadas_entrega']);
      if (TABLES_WITH_UPDATED_AT.has(table)) {
        const nowIso = new Date().toISOString();
        rows = rows.map(r => ({ ...r, updated_at: nowIso }));
      }

      const keys = Object.keys(rows[0]);
      const colsStr = keys.map(k => `"${k}"`).join(', ');

      const valuePlaceholders = [];
      for (const row of rows) {
        const placeholders = [];
        for (const key of keys) {
          let val = row[key];
          if (typeof val === 'object' && val !== null) {
            val = JSON.stringify(val);
          }
          values.push(val);
          placeholders.push(`$${values.length}`);
        }
        valuePlaceholders.push(`(${placeholders.join(', ')})`);
      }

      let onConflictClause = '';
      if (options.ignoreDuplicates) {
        onConflictClause = `ON CONFLICT ("${conflictCol}") DO NOTHING`;
      } else {
        const updateCols = keys.filter(k => k !== conflictCol && k !== 'id' && k !== 'created_at');
        if (updateCols.length > 0) {
          const updateSets = updateCols.map(k => `"${k}" = EXCLUDED."${k}"`).join(', ');
          onConflictClause = `ON CONFLICT ("${conflictCol}") DO UPDATE SET ${updateSets}`;
        } else {
          onConflictClause = `ON CONFLICT ("${conflictCol}") DO NOTHING`;
        }
      }

      const needsFullReturn = Boolean(queryDesc.select || single || maybeSingle);
      const returningClause = needsFullReturn ? 'RETURNING *' : `RETURNING "${conflictCol}"`;
      const sql = `INSERT INTO "${table}" (${colsStr}) VALUES ${valuePlaceholders.join(', ')} ${onConflictClause} ${returningClause}`;
      
      let res;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          res = await pool.query(sql, values);
          break;
        } catch (queryErr) {
          if ((queryErr.code === '40P01' || queryErr.message?.includes('deadlock detected')) && attempt < 3) {
            console.warn(`[db] Deadlock detectado em "${table}", tentando novamente (tentativa ${attempt})...`);
            await new Promise(r => setTimeout(r, 60 * attempt + Math.floor(Math.random() * 80)));
            continue;
          }
          if (table === 'usuarios' && queryErr.message?.includes('usuarios_telefone_key')) {
            try {
              const tel = rows[0]?.telefone;
              if (tel) {
                const norm = cleanAndNormalizePhone(tel);
                const raw = norm.replace(/^55/, '');
                const { rows: canon } = await pool.query('SELECT * FROM usuarios WHERE telefone = $1 OR telefone = $2 LIMIT 1', [norm, raw]);
                if (canon && canon.length > 0) {
                  res = { rows: canon };
                  break;
                }
              }
            } catch (inner) {
              console.warn('Fallback on usuarios_telefone_key insert failed:', inner.message);
            }
          }
          throw queryErr;
        }
      }
      let data = isArray ? res.rows : res.rows[0];
      
      if (table === 'produtos') {
        const prodIds = [...new Set(rows.map(r => r.id).filter(Boolean))];
        if (prodIds.length > 0) {
          try {
            await pool.query(`DELETE FROM "produtos_deletados" WHERE id = ANY($1::bigint[])`, [prodIds]);
          } catch (e) {
            console.error('Error cleaning produtos_deletados on upsert:', e.message);
          }
        }
      }

      if (!data || (isArray && data.length === 0)) {
        data = needsFullReturn ? inputValues : [];
      }
      if (single) {
        data = Array.isArray(data) ? data[0] : data;
      }

      return { data, error: null };
    }

    if (action === 'update') {
      const keys = Object.keys(args);
      if (keys.length === 0) {
        return { data: null, error: { message: 'No columns to update' } };
      }

      const setPhrases = [];
      for (const key of keys) {
        let val = args[key];
        if (typeof val === 'object' && val !== null) {
          val = JSON.stringify(val);
        }
        values.push(val);
        setPhrases.push(`"${key}" = $${values.length}`);
      }

      const TABLES_WITH_UPDATED_AT_UPD = new Set(['pedidos', 'financeiro', 'usuarios', 'despesas', 'produtos', 'jornadas_entrega']);
      if (TABLES_WITH_UPDATED_AT_UPD.has(table) && !keys.includes('updated_at')) {
        setPhrases.push(`"updated_at" = NOW()`);
      }

      const needsFullReturn = Boolean(queryDesc.select || single || maybeSingle);
      const sql = `UPDATE "${table}" SET ${setPhrases.join(', ')} ${whereClause} ${needsFullReturn ? 'RETURNING *' : 'RETURNING id'}`;
      const res = await pool.query(sql, values);
      return { data: res.rows, error: null };
    }

    if (action === 'delete') {
      const sql = `DELETE FROM "${table}" ${whereClause} RETURNING *`;
      const res = await pool.query(sql, values);
      if (table === 'produtos' && res.rows.length > 0) {
        const deletedIds = res.rows.map(r => r.id);
        await pool.query(
          `INSERT INTO "produtos_deletados" (id) SELECT DISTINCT val FROM unnest($1::bigint[]) AS t(val) ON CONFLICT DO NOTHING`,
          [deletedIds]
        );
      }
      if (table === 'pedidos' && res.rows.length > 0) {
        const deletedIds = res.rows.map(r => r.id);
        await pool.query(
          `INSERT INTO "pedidos_deletados" (id) SELECT DISTINCT val FROM unnest($1::bigint[]) AS t(val) ON CONFLICT DO NOTHING`,
          [deletedIds]
        );
      }
      return { data: res.rows, error: null };
    }

    return { data: null, error: { message: `Unsupported action: ${action}` } };
  } catch (err) {
    console.error(`Database error on table ${table}, action ${action}:`, err.message);
    return { data: null, error: { message: err.message, code: err.code } };
  }
}

export async function restoreDbData() {
  console.log('Restoring database from backups, purging existing tables...');
  
  // Clean all tables in reverse dependency order
  await pool.query('DELETE FROM financeiro');
  await pool.query('DELETE FROM pedidos');
  await pool.query('DELETE FROM pedidos_deletados');
  await pool.query('DELETE FROM usuarios');
  await pool.query('DELETE FROM rotas_contatos');
  await pool.query('DELETE FROM rotas_edits');
  await pool.query('DELETE FROM produtos');
  await pool.query('DELETE FROM produtos_deletados');
  await pool.query('DELETE FROM despesas');
  await pool.query('DELETE FROM login_tokens');
  await pool.query('DELETE FROM leads');

  const tables = [
    { name: 'usuarios', pkey: 'id' },
    { name: 'pedidos', pkey: 'id' },
    { name: 'pedidos_deletados', pkey: 'id' },
    { name: 'financeiro', pkey: 'id' },
    { name: 'rotas_contatos', pkey: 'id' },
    { name: 'rotas_edits', pkey: 'id' },
    { name: 'produtos', pkey: 'id' },
    { name: 'despesas', pkey: 'id' },
    { name: 'login_tokens', pkey: 'id' },
    { name: 'leads', pkey: 'id' }
  ];

  const results = [];
  for (const table of tables) {
    const filePath = path.join('scratch', 'backup', `${table.name}.json`);
    try {
      await fs.access(filePath);
    } catch {
      results.push(`Table "${table.name}": no backup file found.`);
      continue;
    }

    const content = await fs.readFile(filePath, 'utf-8');
    let rows = JSON.parse(content);
    if (rows.length === 0) {
      results.push(`Table "${table.name}": 0 rows to restore.`);
      continue;
    }

    // Normalize rows keys (e.g. semdevolucao -> "semDevolucao")
    rows = rows.map(row => {
      const normalized = {};
      for (const k of Object.keys(row)) {
        if (k === 'semdevolucao') {
          normalized['semDevolucao'] = row[k];
        } else {
          normalized[k] = row[k];
        }
      }
      return normalized;
    });

    const CHUNK_SIZE = 100;
    for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
      const chunk = rows.slice(i, i + CHUNK_SIZE);
      const keys = Object.keys(chunk[0]);
      const colsStr = keys.map(k => `"${k}"`).join(', ');

      const values = [];
      const valuePlaceholders = [];

      for (const row of chunk) {
        const placeholders = [];
        for (const key of keys) {
          let val = row[key];
          if (typeof val === 'object' && val !== null) {
            val = JSON.stringify(val);
          }
          values.push(val);
          placeholders.push(`$${values.length}`);
        }
        valuePlaceholders.push(`(${placeholders.join(', ')})`);
      }

      const updateCols = keys.filter(k => k !== table.pkey);
      let onConflict = '';
      if (updateCols.length > 0) {
        const updateSets = updateCols.map(k => `"${k}" = EXCLUDED."${k}"`).join(', ');
        onConflict = `ON CONFLICT ("${table.pkey}") DO UPDATE SET ${updateSets}`;
      } else {
        onConflict = `ON CONFLICT ("${table.pkey}") DO NOTHING`;
      }

      const sql = `INSERT INTO "${table.name}" (${colsStr}) VALUES ${valuePlaceholders.join(', ')} ${onConflict}`;
      await pool.query(sql, values);
    }
    results.push(`Table "${table.name}": successfully restored ${rows.length} rows.`);
  }
  return results;
}

export async function importFluxoWhatsappCsv(clientArg) {
  const csvPath = path.resolve('fluxo_whatsapp.csv');
  try {
    const exists = await fs.access(csvPath).then(() => true).catch(() => false);
    if (!exists) {
      console.log('fluxo_whatsapp.csv not found, skipping CSV import.');
      return;
    }

    const client = clientArg || pool;
    const content = await fs.readFile(csvPath, 'utf8');
    const lines = content.split(/\r?\n/);
    if (lines.length <= 1) return;

    console.log(`Importing ${lines.length - 1} records from fluxo_whatsapp.csv...`);
    let count = 0;
    let currentLine = '';

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) continue;

      currentLine += (currentLine ? '\n' : '') + line;
      const quoteCount = (currentLine.match(/"/g) || []).length;
      if (quoteCount % 2 !== 0) continue;

      const cols = [];
      let inQuotes = false;
      let field = '';
      for (let j = 0; j < currentLine.length; j++) {
        const char = currentLine[j];
        if (char === '"') {
          if (inQuotes && currentLine[j + 1] === '"') {
            field += '"';
            j++;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (char === ',' && !inQuotes) {
          cols.push(field);
          field = '';
        } else {
          field += char;
        }
      }
      cols.push(field);
      currentLine = '';

      if (cols.length >= 10) {
        const id = parseInt(cols[0], 10);
        if (isNaN(id)) continue;
        const telefone = cols[1]?.trim() || '';
        const fluxo = cols[2]?.trim() || '';
        const etapa = cols[3]?.trim() || '';
        const ultima_pergunta = cols[4]?.trim() || '';
        const concluido = cols[5]?.trim() === 'true';
        let dados = '{}';
        try {
          if (cols[6]?.trim()) {
            JSON.parse(cols[6].trim());
            dados = cols[6].trim();
          }
        } catch {}
        const criado_em = cols[7]?.trim() || null;
        const atualizado_em = cols[8]?.trim() || null;
        const ultima_interacao = cols[9]?.trim() || null;

        await client.query(`
          INSERT INTO fluxo_whatsapp (id, telefone, fluxo, etapa, ultima_pergunta, concluido, dados, criado_em, atualizado_em, ultima_interacao)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          ON CONFLICT (id) DO UPDATE SET
            telefone = EXCLUDED.telefone,
            fluxo = EXCLUDED.fluxo,
            etapa = EXCLUDED.etapa,
            ultima_pergunta = EXCLUDED.ultima_pergunta,
            concluido = EXCLUDED.concluido,
            dados = EXCLUDED.dados,
            criado_em = EXCLUDED.criado_em,
            atualizado_em = EXCLUDED.atualizado_em,
            ultima_interacao = EXCLUDED.ultima_interacao
        `, [id, telefone, fluxo, etapa, ultima_pergunta, concluido, dados, criado_em, atualizado_em, ultima_interacao]);
        count++;
      }
    }
    console.log(`Imported/Updated ${count} rows into fluxo_whatsapp table.`);
  } catch (err) {
    console.error('Error importing fluxo_whatsapp.csv:', err.message);
  }
}

export async function recoverMissingProductPrices() {
  console.log('Checking for products with missing or zero prices to recover from orders history...');
  try {
    const res = await pool.query(`
      SELECT data->'items' AS items 
      FROM pedidos 
      WHERE data->'items' IS NOT NULL
      ORDER BY created_at DESC
      LIMIT 1000
    `);

    const priceMap = new Map();
    for (const row of res.rows) {
      const items = Array.isArray(row.items) ? row.items : [];
      for (const item of items) {
        const id = item.id != null ? Number(item.id) : null;
        const preco = Number(item.preco);
        if (id && !isNaN(id) && !isNaN(preco) && preco > 0 && !priceMap.has(id)) {
          priceMap.set(id, preco);
        }
      }
    }

    if (priceMap.size === 0) {
      console.log('[recoverMissingProductPrices] Nenhum item com preço válido encontrado nos pedidos.');
      return { recovered: 0 };
    }

    let count = 0;
    for (const [id, preco] of priceMap.entries()) {
      const up = await pool.query(
        `UPDATE produtos SET preco = $1 WHERE id = $2 AND (preco IS NULL OR preco = 0)`,
        [preco, id]
      );
      count += up.rowCount;
    }

    console.log(`[recoverMissingProductPrices] Recuperados ${count} preços de produtos.`);
    return { recovered: count, uniqueFound: priceMap.size };
  } catch (e) {
    console.error('[recoverMissingProductPrices] Erro:', e.message);
    return { error: e.message };
  }
}
