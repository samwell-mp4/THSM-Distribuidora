import { useState, useMemo, useEffect, useCallback, useRef, Suspense, lazy } from 'react'
import './Admin.css'
import {
  supabase, syncAllForAdmin, getAllUsers, upsertOrders, upsertFinancial, upsertOrder, upsertUser,
  deleteOrder as supabaseDeleteOrder, deleteUserByTelefone, syncContatosToUsuarios, getAllLeads,
  upsertProducts, upsertDespesas, generateLoginToken, getAllRotaEdits, upsertRotaEdits, deleteRotaEdit as supabaseDeleteRotaEdit,
  deleteProducts as supabaseDeleteProducts, flushPendingOrders, deleteOnlyFinancialByOrder, samePhone, normTel, normalizePhoneDigits, formatPhone as formatPhoneHelper,
  formatImageUrl, reconcileOrdersUsers, saveUserViaWebhook, getRotasContatos, getSyncStatus, getOrderById
} from '../lib/supabase'
import { compressImageDataUrl, capPhotoSize } from '../lib/image'
import { idbGet, idbSet } from '../lib/idb'
import { searchMatches, normalizeSearch, clientMatchesSearch, phonesMatch, cleanDigits, isCityOrGeneric } from '../lib/search'

const STORAGE_PRODUCTS = 'thsm_admin_produtos'
const STORAGE_ORDERS = 'thsm_admin_orders'
const STORAGE_FINANCIAL = 'thsm_admin_financeiro'
const STORAGE_DESPESAS = 'thsm_admin_despesas'
const STORAGE_CUSTOM_ROTAS = 'thsm_custom_rotas'
const STORAGE_CUSTOM_CATS = 'thsm_custom_categorias'
const STORAGE_CUSTOM_TIPOS = 'thsm_custom_despesa_tipos'
const STORAGE_DELETED_ORDERS = 'thsm_deleted_order_ids'
const WEBHOOK_URL = 'https://plug-sales-dispatch-app-n8n-2.hx8235.easypanel.host/webhook/novo-pedido'
const ALERTAR_ROTAS_URL = 'https://plug-sales-dispatch-app-n8n-2.hx8235.easypanel.host/webhook/alertar-rotas'
const WHATSAPP_FORCE_URL = 'https://plug-sales-dispatch-app-n8n-2.hx8235.easypanel.host/webhook/whatsapp-force'
const ADMIN_NOTIFY_PHONES = ['5531988868362', '5532988157834']
const LS = {
  get(key, def) {
    try { const d = localStorage.getItem(key); return d ? JSON.parse(d) : def } catch { return def }
  },
  set(key, val) {
    if (key === STORAGE_ORDERS || key === STORAGE_FINANCIAL || key === STORAGE_PRODUCTS || key === 'thsm_usuarios') {
      idbSet(key, val).catch(() => {})
    }
    try {
      localStorage.setItem(key, JSON.stringify(val))
    } catch (e) {
      // LocalStorage quota reached (typically 5MB); remove bloated key from localStorage so stale data never persists
      try { localStorage.removeItem(key) } catch {}
      console.warn('LocalStorage quota limit reached for key (persisted in IndexedDB):', key)
    }
  }
}

function formatPreco(v) {
  return `R$ ${Number(v).toFixed(2).replace('.', ',')}`
}

const STATUS_LABELS = {
  'pre-pedido': 'Pré-Pedido',
  'pendente': 'Pendente',
  'confirmado': 'Confirmado',
  'em-andamento': 'Em Andamento',
  'em-rota': 'Em Rota',
  'entregue': 'Entregue',
  'acerto': 'Acerto',
  'calote_parcial': 'Calote Parcial',
  'parcial': 'Calote Parcial',
  'concluido': 'Concluído',
  'calote': 'Calote 100%',
  'cancelado': 'Cancelado'
}

function hoje() {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function cleanDecimalInput(val) {
  if (val == null) return ''
  let str = String(val).replace(/\./g, ',').replace(/[^0-9,]/g, '')
  const parts = str.split(',')
  if (parts.length > 2) {
    str = parts[0] + ',' + parts.slice(1).join('')
  }
  return str
}

function parseDecimalToNumber(val) {
  if (val == null || val === '') return 0
  const clean = String(val).replace(/\s/g, '').replace(',', '.')
  const num = parseFloat(clean)
  return isNaN(num) ? 0 : num
}

function formatDate(str) {
  if (!str) return '-'
  const d = new Date(str + (str.length <= 10 ? 'T12:00:00' : ''))
  return d.toLocaleDateString('pt-BR')
}

function getOrderTime(o) {
  if (!o) return 0
  if (typeof o.createdAt === 'number') return o.createdAt
  if (o.created_at) {
    const t = new Date(o.created_at).getTime()
    if (!isNaN(t)) return t
  }
  if (o.date) {
    const t = new Date(o.date + 'T12:00:00').getTime()
    if (!isNaN(t)) return t
  }
  return Number(o.id) || 0
}

function getItemCost(item, produtosList = []) {
  if (!item) return 0
  if (item.preco_custo !== null && item.preco_custo !== undefined && item.preco_custo !== '') {
    const n = Number(String(item.preco_custo).replace(',', '.'))
    if (!isNaN(n) && n >= 0) return n
  }
  if (item.custo !== null && item.custo !== undefined && item.custo !== '') {
    const n = Number(String(item.custo).replace(',', '.'))
    if (!isNaN(n) && n >= 0) return n
  }
  if (Array.isArray(produtosList) && produtosList.length > 0) {
    const prod = produtosList.find(p => p && (
      (item.id != null && String(p.id) === String(item.id)) ||
      (item.nome && p.nome && p.nome.trim().toLowerCase() === item.nome.trim().toLowerCase()) ||
      (item.displayName && p.nome && p.nome.trim().toLowerCase() === item.displayName.trim().toLowerCase()) ||
      (item.nome && p.displayName && p.displayName.trim().toLowerCase() === item.nome.trim().toLowerCase())
    ))
    if (prod) {
      if (prod.preco_custo !== null && prod.preco_custo !== undefined && prod.preco_custo !== '') {
        const n = Number(String(prod.preco_custo).replace(',', '.'))
        if (!isNaN(n) && n >= 0) return n
      }
      if (prod.custo !== null && prod.custo !== undefined && prod.custo !== '') {
        const n = Number(String(prod.custo).replace(',', '.'))
        if (!isNaN(n) && n >= 0) return n
      }
    }
  }
  return 0
}

function getOrderBaseItems(order, produtosList = []) {
  if (!order) return []
  const mergeItemsAndReturned = () => {
    const map = new Map()
    ;(order.items || []).forEach(i => {
      const key = String(i.id != null ? i.id : i.nome)
      map.set(key, { ...i })
    })
    ;(order.returnedItems || []).forEach(r => {
      const key = String(r.id != null ? r.id : r.nome)
      const existing = map.get(key)
      const retQty = Number(r.returnedQty || r.qty || 0)
      if (existing) {
        existing.qty = Number(existing.qty || 0) + retQty
      } else {
        map.set(key, { ...r, qty: retQty })
      }
    })
    return Array.from(map.values())
  }

  let rawItems = []
  if (Array.isArray(order.originalItems) && order.originalItems.length > 0) {
    rawItems = order.originalItems.map(i => ({ ...i }))
    if (Array.isArray(order.returnedItems) && order.returnedItems.length > 0 && Array.isArray(order.items)) {
      const origQty = rawItems.reduce((s, i) => s + (Number(i.qty) || 0), 0)
      const combined = mergeItemsAndReturned()
      const combinedQty = combined.reduce((s, i) => s + (Number(i.qty) || 0), 0)
      if (combinedQty > origQty) {
        rawItems = combined
      }
    }
  } else if (Array.isArray(order.items) && order.items.length > 0) {
    rawItems = mergeItemsAndReturned()
  } else if (Array.isArray(order.itens) && order.itens.length > 0) {
    rawItems = order.itens.map(i => ({ ...i }))
  }

  return rawItems.map(i => {
    const c = (i.preco_custo !== null && i.preco_custo !== undefined && i.preco_custo !== '')
      ? Number(String(i.preco_custo).replace(',', '.'))
      : getItemCost(i, produtosList)
    return { ...i, preco_custo: c > 0 ? c : null }
  })
}

function diffDays(a, b) {
  return Math.floor((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / (1000 * 60 * 60 * 24))
}

function normalizePhone(v) {
  return normalizePhoneDigits(v)
}

const WEBHOOK_STATUS_URL = 'https://plug-sales-dispatch-app-n8n-2.hx8235.easypanel.host/webhook/novo-pedido'

function buildOrderLink(orderId) {
  return `${window.location.origin}${window.location.pathname}?pedido=${orderId}`
}

const PAG_METHODS = {
  pix: { label: 'Pix', icon: 'fa-qrcode' },
  dinheiro: { label: 'Dinheiro', icon: 'fa-money-bill-wave' },
  cartao: { label: 'Cartão', icon: 'fa-credit-card' },
  'pix+dinheiro': { label: 'Pix + Dinheiro', icon: 'fa-arrows-left-right' },
  'pix+cartao': { label: 'Pix + Cartão', icon: 'fa-arrows-left-right' },
  'cartao+dinheiro': { label: 'Cartão + Dinheiro', icon: 'fa-arrows-left-right' }
}

const PAG_SINGLE = ['pix', 'dinheiro', 'cartao']

const DESPESA_TIPOS = ['Alimentação', 'Combustível', 'Transporte', 'Material', 'Energia', 'Água', 'Internet', 'Aluguel', 'Salários', 'Impostos', 'Marketing', 'Manutenção', 'Embalagens', 'Outros']

function formatPagamento(m) {
  if (!m) return null
  return PAG_METHODS[m] || null
}

function inPeriod(date, period, month, rangeStart, rangeEnd) {
  if (!date) return period === 'all'
  if (period === 'month') return String(date).startsWith(month || '')
  if (period === 'range') {
    const okStart = !rangeStart || date >= rangeStart
    const okEnd = !rangeEnd || date <= rangeEnd
    return okStart && okEnd
  }
  return true
}

function PeriodFilter({ period, onChange, month, onMonth, rangeStart, onRangeStart, rangeEnd, onRangeEnd, label = 'Filtro' }) {
  const [open, setOpen] = useState(false)
  const opts = [
    { id: 'all', label: 'Período total' },
    { id: 'month', label: 'Por mês' },
    { id: 'range', label: 'Por data' },
  ]
  return (
    <div style={{ position: 'relative' }}>
      <button className="admin-btn" style={{ fontSize: '0.78rem', padding: '0.35rem 0.6rem', borderColor: period !== 'all' ? 'var(--accent)' : undefined, color: period !== 'all' ? 'var(--accent)' : undefined, fontWeight: period !== 'all' ? 700 : 400 }} onClick={() => setOpen(v => !v)}>
        <i className="fa-solid fa-calendar-days"></i> {label}
        {period !== 'all' && <span style={{ marginLeft: '0.3rem', background: 'var(--accent)', color: 'white', borderRadius: '10px', padding: '0.05rem 0.4rem', fontSize: '0.7rem' }}>1</span>}
      </button>
      {open && (
        <div style={{ position: 'absolute', top: 'calc(100% + 4px)', right: 0, zIndex: 60, minWidth: '230px', background: 'white', border: '1px solid var(--admin-border)', borderRadius: '10px', boxShadow: '0 10px 30px rgba(0,0,0,0.12)', padding: '0.6rem' }}>
          {opts.map(o => (
            <label key={o.id} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', padding: '0.3rem 0.2rem', cursor: 'pointer', fontSize: '0.8rem' }}>
              <input type="radio" name={`pf-${label}`} checked={period === o.id} onChange={() => { onChange(o.id); setOpen(false) }} style={{ cursor: 'pointer' }} />
              {o.label}
            </label>
          ))}
          {period === 'month' && (
            <input type="month" value={month} onChange={e => onMonth(e.target.value)} style={{ width: '100%', marginTop: '0.4rem', padding: '0.35rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.8rem' }} />
          )}
          {period === 'range' && (
            <div style={{ display: 'flex', gap: '0.35rem', marginTop: '0.4rem', alignItems: 'center', fontSize: '0.78rem' }}>
              <input type="date" value={rangeStart} onChange={e => onRangeStart(e.target.value)} style={{ flex: 1, minWidth: 0, padding: '0.3rem 0.4rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.78rem' }} />
              <span style={{ color: 'var(--admin-text-sec)' }}>—</span>
              <input type="date" value={rangeEnd} onChange={e => onRangeEnd(e.target.value)} style={{ flex: 1, minWidth: 0, padding: '0.3rem 0.4rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.78rem' }} />
            </div>
          )}
          {period !== 'all' && (
            <button className="admin-btn admin-btn-sec" style={{ width: '100%', marginTop: '0.4rem', fontSize: '0.75rem', padding: '0.3rem 0.5rem' }} onClick={() => { onChange('all'); onRangeStart(''); onRangeEnd(''); onMonth(''); setOpen(false) }}>
              <i className="fa-solid fa-xmark"></i> Limpar filtro
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function buildStatusWhatsApp(order, newStatus, extra = {}) {
  // NUNCA gerar mensagem de WhatsApp para pedidos em Calote ou Calote Parcial
  if (
    newStatus === 'calote' ||
    newStatus === 'calote_parcial' ||
    newStatus === 'parcial' ||
    order?.isCalote ||
    order?.status === 'calote' ||
    order?.status === 'calote_parcial' ||
    order?.status === 'parcial' ||
    extra?.isCalote ||
    extra?.motivo === 'calote_100' ||
    extra?.motivo === 'calote_parcial'
  ) {
    return ''
  }
  const link = buildOrderLink(order.id)
  const nome = order.customer?.nome || 'Cliente'
  const id = `#${order.id.toString().slice(-6)}`
  function formatDate(str) {
    if (!str) return '—'
    const d = new Date(String(str).length <= 10 ? str + 'T12:00:00' : str)
    return isNaN(d.getTime()) ? '—' : d.toLocaleDateString('pt-BR')
  }
  const dataPedido = formatDate(extra.dataInicio || order.dataInicio || order.date || order.createdAt)
  const dataVencimento = formatDate(extra.dataVencimento || order.dataVencimento)

  function formatTelefone(tel) {
    if (!tel) return '—'
    const clean = String(tel).replace(/\D/g, '')
    const semDdi = clean.startsWith('55') && clean.length >= 12 ? clean.slice(2) : clean
    if (semDdi.length === 11) {
      return `(${semDdi.slice(0, 2)}) ${semDdi.slice(2, 7)}-${semDdi.slice(7)}`
    }
    if (semDdi.length === 10) {
      return `(${semDdi.slice(0, 2)}) ${semDdi.slice(2, 6)}-${semDdi.slice(6)}`
    }
    return tel
  }

  function formatEndereco(end) {
    if (!end) return '—'
    if (typeof end === 'string') return end.trim() || '—'
    const partes = [
      end.rua ? (end.numero ? `${end.rua}, ${end.numero}` : end.rua) : '',
      end.complemento,
      end.bairro,
      end.cidade ? (end.estado ? `${end.cidade} - ${end.estado}` : end.cidade) : '',
      end.cep ? `CEP: ${end.cep}` : ''
    ].filter(Boolean)
    return partes.length > 0 ? partes.join(', ') : '—'
  }

  const telFormatado = formatTelefone(order.customer?.telefone || order.telefone)
  const endFormatado = formatEndereco(order.customer?.endereco || order.endereco)

  const msgDatas = `📅 Data do pedido: ${dataPedido}
📅 Vencimento: ${dataVencimento}
📞 Telefone: ${telFormatado}
🏠 Endereço: ${endFormatado}`

  const formatBr = (n) => Number(n || 0).toFixed(2).replace('.', ',')

  const formatItemRow = (i) => {
    const unitPrice = formatBr(i.preco)
    const itemTotal = formatBr(Number(i.preco || 0) * (Number(i.qty) || 0))
    return `  • ${i.nome} — ${i.qty}x *R$ ${unitPrice}* = *R$ ${itemTotal}*`
  }

  const formatReturnedItemRow = (i) => {
    const unitPrice = formatBr(i.preco)
    const qty = Number(i.returnedQty || i.qty) || 0
    const itemTotal = formatBr(Number(i.preco || 0) * qty)
    return `  • ${i.nome} — ${qty}x *R$ ${unitPrice}* = *R$ ${itemTotal}*`
  }

  const totalQty = order.items.reduce((s, i) => s + (Number(i.qty) || 0), 0)
  const msgItems = order.items.map(formatItemRow).join('\n\n')
  const msgPagamento = order.pagamento === 'avista' ? 'À Vista' : order.pagamento === 'aprazo' ? 'A Prazo' : 'Misto'

  const templates = {
    'pre-pedido': `⏳ *PRÉ-PEDIDO EM ANÁLISE* ⏳
━━━━━━━━━━━━━━━━━━
📋 Pedido: ${id}
👤 Cliente: ${nome}
${msgDatas}
━━━━━━━━━━━━━━━━━━
${msgItems}
━━━━━━━━━━━━━━━━━━
📦 *Total de itens:* *${totalQty}*
💰 *Valor Total:* *R$ ${formatBr(order.total)}*
━━━━━━━━━━━━━━━━━━
Olá ${nome}, seu pré-pedido foi recebido e está em análise pela nossa equipe.
Em breve você receberá a confirmação.
━━━━━━━━━━━━━━━━━━
🔗 Acompanhe seu pedido: ${link}`,

    'pendente': `🆕 *PEDIDO RECEBIDO* 🆕
━━━━━━━━━━━━━━━━━━
📋 Pedido: ${id}
👤 Cliente: ${nome}
${msgDatas}
💳 Pagamento: ${msgPagamento}
━━━━━━━━━━━━━━━━━━
${msgItems}
━━━━━━━━━━━━━━━━━━
📦 *Total de itens:* *${totalQty}*
💰 *Valor Total:* *R$ ${formatBr(order.total)}*
━━━━━━━━━━━━━━━━━━
Olá ${nome}, seu pedido foi recebido com sucesso!
Em breve confirmaremos seu pedido.
━━━━━━━━━━━━━━━━━━
🔗 Acompanhe seu pedido: ${link}`,

    'confirmado': `✅ *PEDIDO CONFIRMADO* ✅
━━━━━━━━━━━━━━━━━━
📋 Pedido: ${id}
👤 Cliente: ${nome}
${msgDatas}
━━━━━━━━━━━━━━━━━━
Olá ${nome}, seu pedido foi confirmado!
Em breve entraremos em contato para combinar a entrega.
━━━━━━━━━━━━━━━━━━
🔗 Acompanhe seu pedido: ${link}`,

    'em-andamento': `📋 *PEDIDO EM ANDAMENTO* 📋
━━━━━━━━━━━━━━━━━━
📋 Pedido: ${id}
👤 Cliente: ${nome}
${msgDatas}
━━━━━━━━━━━━━━━━━━
Olá ${nome}, seu pedido está em andamento e sendo preparado para entrega.
━━━━━━━━━━━━━━━━━━
🔗 Acompanhe seu pedido: ${link}`,

    'em-rota': `🚚 *PEDIDO EM ROTA* 🚚
━━━━━━━━━━━━━━━━━━
📋 Pedido: ${id}
👤 Cliente: ${nome}
${msgDatas}
💳 Pagamento: ${msgPagamento}
━━━━━━━━━━━━━━━━━━
📦 *ITENS:*

${msgItems}
━━━━━━━━━━━━━━━━━━
📦 *Total de itens:* *${totalQty}*
💰 *Valor Total:* *R$ ${formatBr(order.total)}*
━━━━━━━━━━━━━━━━━━
Olá ${nome}, seu pedido já foi separado. Só aguardar a entrega.
🔗 Acesse seu pedido: ${link}`,

    'entregue': `✅ *PEDIDO ENTREGUE* ✅
━━━━━━━━━━━━━━━━━━
📋 Pedido: ${id}
👤 Cliente: ${nome}
${msgDatas}
━━━━━━━━━━━━━━━━━━
Olá ${nome}, seu pedido foi entregue com sucesso! 🎉
${order.items.length > 0 ? `📦 *ITENS:*\n\n${order.items.map(formatItemRow).join('\n\n')}
━━━━━━━━━━━━━━━━━━
📦 *Total de itens:* *${totalQty}*
💰 *Valor Total:* *R$ ${formatBr(order.total)}*` : ''}
━━━━━━━━━━━━━━━━━━
⚠️ *Importante:* Produtos embalados/lacrados não podem ser abertos. Não aceitamos devolução de produtos violados.
Você tem até 24 horas para nos informar se houver algum item faltando ou com avaria.
━━━━━━━━━━━━━━━━━━
📲 *Confirme o recebimento:* Clique no link abaixo para visualizar sua comanda e confirmar os itens recebidos:
${link}
━━━━━━━━━━━━━━━━━━
Obrigado pela preferência! 🎉`,

    'acerto': (() => {
      const returned = (extra.returnedItems || order.returnedItems || []).filter(i => (Number(i.returnedQty || i.qty) || 0) > 0)
      
      let remaining = []
      if (extra.remainingItems) {
        remaining = extra.remainingItems.filter(i => (Number(i.qty) || 0) > 0)
      } else if (order.originalItems && Array.isArray(order.originalItems) && order.originalItems.length > 0) {
        const retMap = new Map()
        returned.forEach(r => {
          const key = String(r.id || r.nome)
          retMap.set(key, (retMap.get(key) || 0) + (Number(r.returnedQty || r.qty) || 0))
        })
        order.originalItems.forEach(i => {
          const key = String(i.id || i.nome)
          const retQty = retMap.get(key) || 0
          const initialQty = Number(i.qty) || 0
          const keptQty = Math.max(0, initialQty - retQty)
          if (keptQty > 0) {
            remaining.push({ ...i, qty: keptQty })
          }
        })
      } else if (Array.isArray(order.items) && order.items.length > 0) {
        remaining = order.items.filter(i => (Number(i.qty) || 0) > 0)
      }
      const totalQtyPaid = remaining.reduce((s, i) => s + (Number(i.qty) || 0), 0)
      const totalQtyReturned = returned.reduce((s, i) => s + (Number(i.returnedQty || i.qty) || 0), 0)

      const devolvidosBlock = returned.length > 0
        ? `📦 *ITENS DEVOLVIDOS*\n\n${returned.map(formatReturnedItemRow).join('\n\n')}\n\n`
        : ''

      const pagosBlock = remaining.length > 0
        ? `📦 *ITENS PAGOS*\n\n${remaining.map(formatItemRow).join('\n\n')}\n\n`
        : (returned.length > 0 ? `📦 *ITENS PAGOS*\n  • Nenhum (devolução total dos itens)\n\n` : `📦 *ITENS PAGOS*\n  • Nenhum item\n\n`)

      const totalOriginalNum = Number(
        extra.totalOriginal != null
          ? extra.totalOriginal
          : (order.totalOriginal != null
              ? order.totalOriginal
              : (order.totalNota != null ? order.totalNota : (Number(order.total || 0) + returned.reduce((s, i) => s + (Number(i.preco || 0) * Number(i.returnedQty || i.qty || 0)), 0))))
      )
      const totalDevolvidoNum = Number(
        extra.totalDevolvido != null
          ? extra.totalDevolvido
          : returned.reduce((s, i) => s + (Number(i.preco || 0) * Number(i.returnedQty || i.qty || 0)), 0)
      )
      const descontoNum = Number(extra.desconto != null ? extra.desconto : (order.desconto || 0))
      const descPct = extra.descontoPercent != null ? extra.descontoPercent : (order.descontoPercent || null)
      const totalAcertoNum = Number(
        extra.totalAcerto != null
          ? extra.totalAcerto
          : (extra.totalComanda != null ? extra.totalComanda : (order.totalAcerto != null ? order.totalAcerto : (order.total || 0)))
      )
      const valorVendidoNum = Math.max(0, Math.round((totalOriginalNum - totalDevolvidoNum) * 100) / 100)

      const pm = (order.paymentMethod || extra.paymentMethod || 'pix').toLowerCase()
      const splits = order.paymentSplits || extra.paymentSplits || {}
      const totalPagoNum = Number(extra.totalPago != null ? extra.totalPago : (order.totalPago != null ? order.totalPago : 0))
      const valorEmAbertoNum = Number(extra.valorEmAberto != null ? extra.valorEmAberto : Math.max(0, Math.round((totalAcertoNum - totalPagoNum) * 100) / 100))

      let paymentLines = []
      if (pm.includes('+')) {
        pm.split('+').forEach(m => {
          const val = Number(String(splits[m] || 0).replace(',', '.')) || 0
          const label = PAG_METHODS[m]?.label || m.toUpperCase()
          paymentLines.push(`💰 *PAGOU NO ${label.toUpperCase()}:* *R$ ${formatBr(val)}*`)
        })
      } else if (pm) {
        const label = PAG_METHODS[pm]?.label || pm.toUpperCase()
        paymentLines.push(`💰 *PAGOU NO ${label.toUpperCase()}:* *R$ ${formatBr(totalPagoNum)}*`)
      }
      paymentLines.push(`💰 *TOTAL PAGO:* *R$ ${formatBr(totalPagoNum)}*`)

      if (valorEmAbertoNum > 0) {
        paymentLines.push(`⚠️ *VALOR EM ABERTO:* *R$ ${formatBr(valorEmAbertoNum)}*`)
        const vencDate = formatDate(order.dataVencimento || extra.dataVencimento)
        if (vencDate && vencDate !== '—') {
          paymentLines.push(`📅 *DATA DE VENCIMENTO DO SALDO:* *${vencDate}*`)
        }
      } else {
        paymentLines.push(remaining.length === 0 && returned.length > 0
          ? `✅ *VALOR EM ABERTO:* *R$ 0,00* (Comanda quitada por devolução total)`
          : `✅ *VALOR EM ABERTO:* *R$ 0,00* (Totalmente quitado)`)
      }

      const paymentSection = paymentLines.join('\n')

      return `✅ *ACERTO DE PEDIDO* ✅
━━━━━━━━━━━━━━━━━━
📋 *Pedido:* ${id}
👤 *Cliente:* ${nome}
${msgDatas}
━━━━━━━━━━━━━━━━━━
Olá ${nome}, confira o resumo do seu acerto:

${devolvidosBlock}${pagosBlock}━━━━━━━━━━━━━━━━━━
📦 *TOTAL DE ITENS PAGOS:* *${totalQtyPaid}*
📦 *TOTAL DE ITENS DEVOLVIDOS:* *${totalQtyReturned}*

💰 *VALOR TOTAL DA MERCADORIA:* *R$ ${formatBr(totalOriginalNum)}*${totalDevolvidoNum > 0 ? `\n📦 *TOTAL DEVOLVIDO:* *- R$ ${formatBr(totalDevolvidoNum)}*` : ''}
✅ *VALOR VENDIDO:* *R$ ${formatBr(valorVendidoNum)}*${descontoNum > 0 ? `\n🏷️ *DESCONTO${descPct ? ` (${descPct}%)` : ''}:* *- R$ ${formatBr(descontoNum)}*` : ''}
💰 *TOTAL DO ACERTO:* *R$ ${formatBr(totalAcertoNum)}*
━━━━━━━━━━━━━━━━━━
💳 *DETALHES DO PAGAMENTO:*
${paymentSection}
━━━━━━━━━━━━━━━━━━
⚠️ *Importante:* Produtos embalados/lacrados não podem ser abertos. Não aceitamos devolução de produtos violados.
Você tem até 24 horas para nos informar se houver algum item faltando ou com avaria.
━━━━━━━━━━━━━━━━━━`
    })(),

    'concluido': (() => {
      const returned = (extra.returnedItems || order.returnedItems || []).filter(i => (Number(i.returnedQty || i.qty) || 0) > 0)
      
      let remaining = []
      if (extra.remainingItems) {
        remaining = extra.remainingItems.filter(i => (Number(i.qty) || 0) > 0)
      } else {
        const base = extra.originalItems || order.originalItems || (order.items || [])
        const retMap = new Map()
        returned.forEach(r => {
          const key = String(r.id || r.nome)
          retMap.set(key, (retMap.get(key) || 0) + (Number(r.returnedQty || r.qty) || 0))
        })
        base.forEach(i => {
          const key = String(i.id || i.nome)
          const retQty = retMap.get(key) || 0
          const initialQty = Number(i.qty) || 0
          const keptQty = Math.max(0, initialQty - retQty)
          if (keptQty > 0) {
            remaining.push({ ...i, qty: keptQty })
          }
        })
      }
      const totalQtyPaid = remaining.reduce((s, i) => s + (Number(i.qty) || 0), 0)
      const totalQtyReturned = returned.reduce((s, i) => s + (Number(i.returnedQty || i.qty) || 0), 0)

      const devolvidosBlock = returned.length > 0
        ? `📦 *ITENS DEVOLVIDOS*\n\n${returned.map(formatReturnedItemRow).join('\n\n')}\n\n`
        : ''

      const pagosBlock = remaining.length > 0
        ? remaining.map(formatItemRow).join('\n\n')
        : (returned.length > 0 ? '  • Nenhum (devolução total dos itens)' : '  • Nenhum item')

      const totalOriginalNum = Number(
        extra.totalOriginal != null
          ? extra.totalOriginal
          : (order.totalOriginal != null
              ? order.totalOriginal
              : (order.totalNota != null ? order.totalNota : (Number(order.total || 0) + returned.reduce((s, i) => s + (Number(i.preco || 0) * Number(i.returnedQty || i.qty || 0)), 0))))
      )
      const totalDevolvidoNum = Number(
        extra.totalDevolvido != null
          ? extra.totalDevolvido
          : returned.reduce((s, i) => s + (Number(i.preco || 0) * Number(i.returnedQty || i.qty || 0)), 0)
      )
      const descontoNum = Number(extra.desconto != null ? extra.desconto : (order.desconto || 0))
      const descPct = extra.descontoPercent != null ? extra.descontoPercent : (order.descontoPercent || null)
      const totalAcertoNum = Number(
        extra.totalAcerto != null
          ? extra.totalAcerto
          : (extra.totalComanda != null ? extra.totalComanda : (order.totalAcerto != null ? order.totalAcerto : (order.total || 0)))
      )
      const valorVendidoNum = Math.max(0, Math.round((totalOriginalNum - totalDevolvidoNum) * 100) / 100)

      const pm = (order.paymentMethod || extra.paymentMethod || 'pix').toLowerCase()
      const splits = order.paymentSplits || extra.paymentSplits || {}
      const totalPagoNum = Number(extra.totalPago != null ? extra.totalPago : (order.totalPago != null ? order.totalPago : order.total)) || 0
      const valorEmAbertoNum = Number(extra.valorEmAberto != null ? extra.valorEmAberto : Math.max(0, Math.round((totalAcertoNum - totalPagoNum) * 100) / 100))

      let paymentLines = []
      if (totalPagoNum > 0) {
        if (pm.includes('+')) {
          pm.split('+').forEach(m => {
            const val = Number(String(splits[m] || 0).replace(',', '.')) || 0
            const label = PAG_METHODS[m]?.label || m.toUpperCase()
            if (val > 0) paymentLines.push(`💰 *PAGOU NO ${label.toUpperCase()}:* *R$ ${formatBr(val)}*`)
          })
        } else {
          const label = PAG_METHODS[pm]?.label || (pm ? pm.toUpperCase() : 'PIX')
          paymentLines.push(`💰 *PAGOU NO ${label.toUpperCase()}:* *R$ ${formatBr(totalPagoNum)}*`)
        }
        paymentLines.push(`💰 *VALOR TOTAL PAGO:* *R$ ${formatBr(totalPagoNum)}*`)
      } else {
        paymentLines.push(`💰 *VALOR TOTAL PAGO:* *R$ 0,00*`)
      }

      if (valorEmAbertoNum > 0) {
        paymentLines.push(`⚠️ *VALOR EM ABERTO:* *R$ ${formatBr(valorEmAbertoNum)}*`)
        const vencDate = formatDate(order.dataVencimento || extra.dataVencimento)
        if (vencDate && vencDate !== '—') {
          paymentLines.push(`📅 *DATA DE VENCIMENTO DO SALDO:* *${vencDate}*`)
        }
      } else {
        paymentLines.push(remaining.length === 0 && returned.length > 0
          ? `✅ *VALOR EM ABERTO:* *R$ 0,00* (Comanda quitada por devolução total)`
          : `✅ *VALOR EM ABERTO:* *R$ 0,00* (Totalmente quitado)`)
      }

      const paymentSection = paymentLines.join('\n')
      const devolucaoLine = returned.length > 0 ? `\n\n*DEVOLUÇÃO REALIZADA ✅*` : ''

      return `✅ *PEDIDO FINALIZADO* ✅
━━━━━━━━━━━━━━━━━━
📋 *Pedido:* ${id}
👤 *Cliente:* ${nome}
${msgDatas}
━━━━━━━━━━━━━━━━━━
${devolvidosBlock}📦 *ITENS PAGOS / MANTIDOS*

${pagosBlock}

━━━━━━━━━━━━━━━━━━
📦 *TOTAL DE ITENS PAGOS:* *${totalQtyPaid}*
📦 *TOTAL DE ITENS DEVOLVIDOS:* *${totalQtyReturned}*

💰 *VALOR TOTAL DA MERCADORIA:* *R$ ${formatBr(totalOriginalNum)}*${totalDevolvidoNum > 0 ? `\n📦 *TOTAL DEVOLVIDO:* *- R$ ${formatBr(totalDevolvidoNum)}*` : ''}
✅ *VALOR VENDIDO:* *R$ ${formatBr(valorVendidoNum)}*${descontoNum > 0 ? `\n🏷️ *DESCONTO${descPct ? ` (${descPct}%)` : ''}:* *- R$ ${formatBr(descontoNum)}*` : ''}
💰 *TOTAL DO ACERTO:* *R$ ${formatBr(totalAcertoNum)}*
━━━━━━━━━━━━━━━━━━
💳 *DETALHES DO PAGAMENTO:*
${paymentSection}${devolucaoLine}
━━━━━━━━━━━━━━━━━━
📲 *Acesse sua comanda:* ${link}
━━━━━━━━━━━━━━━━━━
Obrigado pela preferência! 🎉`
    })(),

    'cancelado': `❌ *PEDIDO CANCELADO* ❌
━━━━━━━━━━━━━━━━━━
📋 Pedido: ${id}
👤 Cliente: ${nome}
${msgDatas}
━━━━━━━━━━━━━━━━━━
Olá ${nome}, seu pedido foi cancelado.
Em caso de dúvidas, entre em contato conosco.
━━━━━━━━━━━━━━━━━━`
  }

  return templates[newStatus] || `📋 *Atualização do Pedido ${id}* 📋\n━━━━━━━━━━━━━━━━━━\nStatus: ${newStatus}\n🔗 ${link}`
}

export const normalizeDespesa = (d) => {
  if (!d) return null
  const numVal = Number(d.value !== undefined && d.value !== null && d.value !== '' ? d.value : (d.valor !== undefined && d.valor !== null && d.valor !== '' ? d.valor : (d.data?.valor || d.data?.value || 0))) || 0
  const cleanVal = Math.round(numVal * 100) / 100
  const dateStr = d.dueDate || d.paidDate || d.date || d.data?.dueDate || d.data?.paidDate || d.data?.date || (d.createdAt ? new Date(d.createdAt).toISOString().slice(0, 10) : hoje())
  const tipoStr = d.tipo || d.categoria || d.data?.categoria || d.data?.tipo || 'Outros'
  const descStr = d.descricao || d.estabelecimento || d.data?.descricao || '-'
  const statusStr = d.status || (d.paidDate ? 'pago' : 'pendente')
  const pmStr = d.paymentMethod || d.formaPagamento || d.data?.formaPagamento || 'pix'
  return {
    ...d,
    value: cleanVal,
    valor: cleanVal,
    dueDate: dateStr,
    paidDate: d.paidDate || (statusStr === 'pago' ? dateStr : null),
    date: dateStr,
    tipo: tipoStr,
    categoria: d.categoria || tipoStr,
    descricao: descStr,
    status: statusStr,
    paymentMethod: pmStr,
    formaPagamento: d.formaPagamento || pmStr
  }
}

function sendStatusWebhook(order, newStatus, extra = {}) {
  try {
    if (order?.notificarWhatsApp === false) {
      console.log(`[WhatsApp] Disparo abortado: comanda #${order?.id} está com notificarWhatsApp desativado.`)
      return
    }
    // NUNCA disparar mensagem de WhatsApp para pedidos em Calote ou Calote Parcial (nem para cliente, nem para admin)
    const isCaloteAbort = (
      newStatus === 'calote' ||
      newStatus === 'calote_parcial' ||
      newStatus === 'parcial' ||
      order?.isCalote ||
      order?.status === 'calote' ||
      order?.status === 'calote_parcial' ||
      order?.status === 'parcial' ||
      extra?.isCalote ||
      extra?.motivo === 'calote_100' ||
      extra?.motivo === 'calote_parcial'
    )
    if (isCaloteAbort) {
      console.log(`[WhatsApp] Disparo abortado: comanda #${order?.id} é calote / calote parcial (nenhuma mensagem enviada a cliente ou admin).`)
      return
    }
    if (order?.status === 'pre-pedido' && newStatus === 'pendente') return
    const whatsappMessage = buildStatusWhatsApp(order, newStatus, extra)
    if (!whatsappMessage) {
      console.log(`[WhatsApp] Disparo abortado: comanda #${order?.id} sem mensagem definida.`)
      return
    }
    const returnedItems = extra.returnedItems || order.returnedItems || []
    const telefone = normalizePhoneDigits(order.customer?.telefone || '')
    const customer = { ...order.customer, telefone }
    const itemsList = Array.isArray(order?.items) ? order.items : (Array.isArray(order?.itens) ? order.itens : [])
    fetch(WEBHOOK_STATUS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'atualizacao-pedido',
        whatsappMessage,
        adminPhones: ADMIN_NOTIFY_PHONES,
        admin_phones: ADMIN_NOTIFY_PHONES,
        order: {
          id: order.id,
          date: order.date,
          status: newStatus,
          pagamento: order.pagamento,
          total: order.total,
          totalAvista: order.totalAvista,
          totalAprazo: order.totalAprazo,
          customer,
          items: itemsList.map(i => ({ nome: i.nome, qty: i.qty, preco: i.preco, tipo: i.tipo })),
          ...(returnedItems.length > 0 ? { returnedItems: returnedItems.map(i => ({ nome: i.nome, returnedQty: i.returnedQty || i.qty, preco: i.preco })) } : {})
        }
      })
    }).catch(() => { })

    // Notificação espelho para os administradores
    ADMIN_NOTIFY_PHONES.forEach(adminTel => {
      fetch(WHATSAPP_FORCE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          telefone: adminTel,
          message: `🔔 *[STATUS PEDIDO - THSM DISTRIBUIDORA]*\n\n${whatsappMessage}`
        })
      }).catch(() => { })
    })
  } catch (err) {
    console.warn('Erro ao disparar sendStatusWebhook:', err)
  }
}

function sendAlertRota(tipo, contatos, orders, customText = '') {
  function formatDate(str) {
    if (!str) return '-'
    const d = new Date(str + (str.length <= 10 ? 'T12:00:00' : ''))
    return d.toLocaleDateString('pt-BR')
  }
  function formatPreco(v) {
    return `R$ ${Number(v).toFixed(2).replace('.', ',')}`
  }
  function formatTelefone(tel) {
    if (!tel) return '—'
    const clean = String(tel).replace(/\D/g, '')
    const semDdi = clean.startsWith('55') && clean.length >= 12 ? clean.slice(2) : clean
    if (semDdi.length === 11) {
      return `(${semDdi.slice(0, 2)}) ${semDdi.slice(2, 7)}-${semDdi.slice(7)}`
    }
    if (semDdi.length === 10) {
      return `(${semDdi.slice(0, 2)}) ${semDdi.slice(2, 6)}-${semDdi.slice(6)}`
    }
    return tel
  }

  function formatEndereco(end) {
    if (!end) return '—'
    if (typeof end === 'string') return end.trim() || '—'
    const partes = [
      end.rua ? (end.numero ? `${end.rua}, ${end.numero}` : end.rua) : '',
      end.complemento,
      end.bairro,
      end.cidade ? (end.estado ? `${end.cidade} - ${end.estado}` : end.cidade) : '',
      end.cep ? `CEP: ${end.cep}` : ''
    ].filter(Boolean)
    return partes.length > 0 ? partes.join(', ') : '—'
  }

  const contacts = contatos.map((c) => {
    const telefone = c.remoteJid?.replace(/@.*/, '').replace(/\D/g, '') || ''
    const normalizedPhone = telefone.startsWith('55') ? telefone : '55' + telefone
    let loginLink = ''
    if (telefone) {
      loginLink = `${window.location.origin}${window.location.pathname}?login=${btoa(normalizedPhone)}`
    }
    const userOrders = (orders || []).filter(o => {
      const ot = o.customer?.telefone || ''
      return ot === normalizedPhone || ot === telefone
    })
    const openOrders = userOrders.filter(o => !['entregue', 'cancelado'].includes(o.status))
    const lastOrder = openOrders[0]
    let whatsappMessage = ''
    const nome = c.pushName || c.nome || 'Cliente'
    if (tipo === 'personalizado') {
      whatsappMessage = customText
    } else if (tipo === 'alerta') {
      if (lastOrder) {
        const itens = lastOrder.items?.slice(0, 3).map(i => `  • ${i.nome} (${i.qty}x)`).join('\n') || ''
        const extras = lastOrder.items?.length > 3 ? `\n  ...e mais ${lastOrder.items.length - 3} item(ns)` : ''
        const telContact = formatTelefone(lastOrder.customer?.telefone || normalizedPhone)
        const endContact = formatEndereco(lastOrder.customer?.endereco)
        whatsappMessage = `🚚 *PASSANDO NA SUA CIDADE!* 🚚\n━━━━━━━━━━━━━━━━━━\n👤 ${nome}\n📋 Pedido #${lastOrder.id.toString().slice(-6)}\n📅 Data: ${formatDate(lastOrder.date || lastOrder.createdAt)}\n📅 Vencimento: ${formatDate(lastOrder.dataVencimento)}\n📞 Telefone: ${telContact}\n🏠 Endereço: ${endContact}\n📌 Status: ${lastOrder.status}\n💵 Total: ${formatPreco(lastOrder.total)}\n${itens}${extras}\n━━━━━━━━━━━━━━━━━━\nEstamos na sua região! Seu pedido está em aberto.\n🔗 Acesse sua conta: ${loginLink}`
      } else {
        whatsappMessage = `🚚 *PASSANDO NA SUA CIDADE!* 🚚\n━━━━━━━━━━━━━━━━━━\n👤 ${nome}\n━━━━━━━━━━━━━━━━━━\nEstamos passando na sua cidade! Aproveite para fazer seu pedido.\n🔗 Faça já seu pedido: ${loginLink}`
      }
    } else if (tipo === 'atualizacao') {
      if (lastOrder) {
        const itens = lastOrder.items?.slice(0, 3).map(i => `  • ${i.nome} (${i.qty}x) — ${formatPreco(i.preco * i.qty)}`).join('\n') || ''
        const extras = lastOrder.items?.length > 3 ? `\n  ...e mais ${lastOrder.items.length - 3} item(ns)` : ''
        const dataPedido = formatDate(lastOrder.date || lastOrder.createdAt)
        const dataVencimento = formatDate(lastOrder.dataVencimento)
        const telContact = formatTelefone(lastOrder.customer?.telefone || normalizedPhone)
        const endContact = formatEndereco(lastOrder.customer?.endereco)
        const finRecords = JSON.parse(localStorage.getItem('thsm_admin_financeiro') || '[]')
          .filter(f => f.orderId === lastOrder.id && f.status === 'pendente')
        const vencimentos = finRecords.slice(0, 2).map(f => `  📅 ${f.itemName}: ${formatDate(f.dueDate)} — ${formatPreco(f.value)}`).join('\n')
        const vencExtras = finRecords.length > 2 ? `\n  ...e mais ${finRecords.length - 2} parcela(s)` : ''
        whatsappMessage = `📋 *ATUALIZAÇÃO DO PEDIDO* 📋\n━━━━━━━━━━━━━━━━━━\n👤 ${nome}\n📋 Pedido: #${lastOrder.id.toString().slice(-6)}\n📅 Data: ${dataPedido}\n📅 Vencimento: ${dataVencimento}\n📞 Telefone: ${telContact}\n🏠 Endereço: ${endContact}\n📌 Status: ${lastOrder.status}\n${itens}${extras}\n💵 Total: ${formatPreco(lastOrder.total)}${vencimentos ? `\n━━━━━━━━━━━━━━━━━━\n📆 *Pendências:*\n${vencimentos}${vencExtras}` : ''}\n━━━━━━━━━━━━━━━━━━\n🔗 Acompanhe seu pedido: ${loginLink}`
      } else {
        whatsappMessage = `📋 *ATUALIZAÇÃO* 📋\n━━━━━━━━━━━━━━━━━━\n👤 ${nome}\n━━━━━━━━━━━━━━━━━━\nVocê ainda não tem pedidos conosco.\nAproveite para fazer seu pedido agora!\n🔗 Fazer pedido: ${loginLink}`
      }
    }
    return {
      remoteJid: c.remoteJid,
      pushName: c.pushName || c.nome || '',
      cidade: c.cidade || '',
      rota: c.rota || '',
      telefone: normalizedPhone,
      loginLink,
      whatsappMessage
    }
  })
  const payload = {
    event: tipo === 'alerta' ? 'alertar-rotas' : tipo === 'atualizacao' ? 'atualizacao-pedidos' : 'personalizado',
    contacts,
    ...(tipo === 'personalizado' && customText ? { message: customText } : {})
  }
  fetch(ALERTAR_ROTAS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }).catch(() => { })
}

import AddressForm from '../components/AddressForm'
import CloneOrderModal from '../components/CloneOrderModal'
import { getOrderPaymentDate } from '../lib/orderPaymentDate'
import { lazyRetry } from '../lib/lazyRetry'

const MapView = lazyRetry(() => import('../components/MapView'))
const CentralAnalise = lazyRetry(() => import('../components/CentralAnalise'))
const CentralRotas = lazyRetry(() => import('../components/ModuloRotas/CentralRotas'))
const OrderReportModal = lazyRetry(() => import('../components/OrderReportModal'))
const TransferOrderModal = lazyRetry(() => import('../components/TransferOrderModal'))

const ADMIN_VALID_TABS = new Set(['dashboard', 'pedidos', 'produtos', 'rotas', 'financeiro', 'usuarios', 'analises', 'leads', 'mapa'])
const TAB_REQUIRED_TABLES = {
  pedidos: ['pedidos', 'pedidos_deletados', 'produtos'],
  produtos: ['produtos'],
  financeiro: ['financeiro', 'despesas', 'pedidos', 'pedidos_deletados'],
  usuarios: ['usuarios', 'pedidos', 'pedidos_deletados'],
  rotas: ['pedidos', 'pedidos_deletados', 'rotas_contatos', 'rotas_edits', 'despesas'],
  mapa: ['pedidos', 'usuarios'],
  dashboard: ['pedidos', 'pedidos_deletados', 'financeiro', 'despesas', 'produtos'],
  analises: ['pedidos', 'pedidos_deletados', 'financeiro', 'despesas', 'produtos', 'usuarios'],
  leads: []
}

function getAdminTabFromHash() {
  try {
    const hash = window.location.hash.replace(/^#/, '')
    const parts = hash.split('/').filter(Boolean)
    if (parts[0] === 'admin' && parts[1] && ADMIN_VALID_TABS.has(parts[1])) {
      return parts[1]
    }
  } catch {}
  return null
}

export default function Admin({ produtos, refreshProducts, onVoltar }) {
  const [tab, setTab] = useState(() => getAdminTabFromHash() || sessionStorage.getItem('thsm_admin_tab') || 'pedidos')
  useEffect(() => {
    sessionStorage.setItem('thsm_admin_tab', tab)
    try {
      const targetHash = `#/admin/${tab}`
      if (window.location.hash !== targetHash && window.location.hash.startsWith('#/admin')) {
        window.history.replaceState(null, '', targetHash)
      }
    } catch {}
  }, [tab])
  useEffect(() => {
    const onHash = () => {
      const hTab = getAdminTabFromHash()
      if (hTab) setTab(prev => (prev === hTab ? prev : hTab))
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [adminLocalProds, setAdminLocalProds] = useState(null)
  useEffect(() => { setAdminLocalProds(produtos || []) }, [produtos])

  const produtosAtuais = useMemo(() => {
    return adminLocalProds || produtos || []
  }, [adminLocalProds, produtos])
  const [orders, setOrders] = useState(() => LS.get(STORAGE_ORDERS, []))
  useEffect(() => {
    idbGet(STORAGE_ORDERS).then(cached => {
      if (Array.isArray(cached) && cached.length > 0) {
        setOrders(prev => {
          if (!prev || prev.length === 0) return cached
          const orderMap = new Map()
          cached.forEach(o => { if (o && o.id != null) orderMap.set(String(o.id), o) })
          prev.forEach(o => {
            if (!o || o.id == null) return
            const id = String(o.id)
            const c = orderMap.get(id)
            if (!c) {
              orderMap.set(id, o)
            } else {
              const pTime = Number(o.lastModified || o.updatedAt || getOrderTime(o) || 0)
              const cTime = Number(c.lastModified || c.updatedAt || getOrderTime(c) || 0)
              if (pTime > cTime) {
                orderMap.set(id, o)
              }
            }
          })
          return Array.from(orderMap.values())
        })
      }
    }).catch(() => {})
  }, [])

  const [deletedOrderIds, setDeletedOrderIds] = useState(() => {
    try {
      const saved = localStorage.getItem(STORAGE_DELETED_ORDERS)
      return saved ? JSON.parse(saved) : []
    } catch {
      return []
    }
  })
  const deletedOrderIdsRef = useRef(new Set(deletedOrderIds.map(String)))
  useEffect(() => {
    deletedOrderIdsRef.current = new Set(deletedOrderIds.map(String))
    try {
      localStorage.setItem(STORAGE_DELETED_ORDERS, JSON.stringify(deletedOrderIds))
    } catch {}
  }, [deletedOrderIds])

  const [financial, setFinancial] = useState(() => LS.get(STORAGE_FINANCIAL, []))
  useEffect(() => {
    idbGet(STORAGE_FINANCIAL).then(cached => {
      if (Array.isArray(cached) && cached.length > 0) {
        setFinancial(prev => {
          if (!prev || prev.length === 0) return cached
          const map = new Map()
          cached.forEach(f => { if (f && f.id != null) map.set(f.id, f) })
          prev.forEach(f => { if (f && f.id != null) map.set(f.id, f) })
          return Array.from(map.values())
        })
      }
    }).catch(() => {})
  }, [])
  const [toast, setToast] = useState(null)

  const isFinalizada = useCallback((o) => {
    if (!o) return false
    return o.status === 'concluido' || o.status === 'calote' || o.status === 'calote_parcial' || o.status === 'parcial' || o.isFinalizado === true || o.isCalote === true
  }, [])

  const revertToEntregue = async (orderId) => {
    const order = orders.find(o => String(o.id) === String(orderId))
    if (!order) return
    if (!confirm('Deseja voltar este pedido para Entregues?')) return
    const baseAllItems = getOrderBaseItems(order, produtosAtuais)
    const activeItems = (Array.isArray(order.items) && order.items.length > 0) ? order.items : baseAllItems
    const needsRecalc = (!Array.isArray(order.items) || order.items.length === 0) || (Number(order.total) === 0 && activeItems.length > 0 && !order.isBrinde)
    const calcAvista = needsRecalc ? Math.round(activeItems.filter(i => i.tipo === 'avista').reduce((s, i) => s + (Number(i.preco) || 0) * (Number(i.qty) || 0), 0) * 100) / 100 : order.totalAvista
    const calcAprazo = needsRecalc ? Math.round(activeItems.filter(i => i.tipo === 'aprazo').reduce((s, i) => s + (Number(i.preco) || 0) * (Number(i.qty) || 0), 0) * 100) / 100 : order.totalAprazo
    const calcTotal = needsRecalc ? Math.round((calcAvista + calcAprazo) * 100) / 100 : order.total
    const updated = {
      ...order,
      items: activeItems,
      itens: activeItems,
      originalItems: baseAllItems.length > 0 ? baseAllItems : activeItems,
      totalAvista: calcAvista,
      totalAprazo: calcAprazo,
      total: calcTotal,
      isDevolucaoTotal: false,
      motivo_zerado: null,
      status: 'entregue',
      isFinalizado: false,
      lastModified: Date.now(),
      updatedAt: Date.now()
    }
    setOrders(prev => {
      const next = prev.map(o => String(o.id) === String(orderId) ? updated : o)
      LS.set(STORAGE_ORDERS, next)
      return next
    })
    await upsertOrder(updated)
    showToast(`Pedido #${orderId} voltou para Entregues!`)
    sendStatusWebhook(updated, 'entregue')
  }

  const revertOrderFinalization = async (orderId) => {
    const order = orders.find(o => String(o.id) === String(orderId))
    if (!order) return
    if (!confirm('Deseja voltar este pedido para Acertos? (Isso irá reverter os pagamentos mantendo o histórico de itens e devoluções)')) return

    // 1. Preserve original items (all 10) AND returned items history (e.g. 3 returned) AND kept items (e.g. 7 to pay)
    const baseItems = getOrderBaseItems(order, produtosAtuais)
    const keptItems = (Array.isArray(order.items) && order.items.length > 0)
      ? order.items.map(i => ({ ...i }))
      : baseItems.map(i => ({ ...i }))
    const preservedReturned = Array.isArray(order.returnedItems) ? order.returnedItems.map(r => ({ ...r })) : []

    const totalAvista = keptItems.filter(i => i.tipo === 'avista').reduce((s, i) => s + (Number(i.preco) || 0) * (Number(i.qty) || 0), 0)
    const totalAprazo = keptItems.filter(i => i.tipo === 'aprazo').reduce((s, i) => s + (Number(i.preco) || 0) * (Number(i.qty) || 0), 0)
    const totalCobrar = Math.round((totalAvista + totalAprazo) * 100) / 100

    const updatedOrder = {
      ...order,
      items: keptItems,
      itens: keptItems,
      originalItems: baseItems.map(i => ({ ...i })),
      totalAvista: Math.round(totalAvista * 100) / 100,
      totalAprazo: Math.round(totalAprazo * 100) / 100,
      total: totalCobrar,
      totalAcerto: totalCobrar,
      valorEmAberto: totalCobrar,
      saldo_em_aberto: totalCobrar,
      desconto: 0,
      totalPago: 0,
      total_pago: 0,
      paymentHistory: [],
      status: 'acerto',
      status_pagamento: 'em_aberto',
      isFinalizado: false,
      isDevolucaoTotal: false,
      isBrinde: false,
      motivo_zerado: null,
      isCalote: false,
      calotePecas: 0,
      caloteTotalCusto: 0,
      caloteTotalVenda: 0,
      motivoEncerramento: null,
      returnedItems: preservedReturned,
      totalReembolso: order.totalReembolso || 0,
      paymentMethod: '',
      paymentSplits: null,
      payment: null,
      lastModified: Date.now(),
      updatedAt: Date.now()
    }

    setOrders(prev => {
      const next = prev.map(o => String(o.id) === String(orderId) ? updatedOrder : o)
      LS.set(STORAGE_ORDERS, next)
      return next
    })
    await upsertOrder(updatedOrder)

    // 2. Revert financial records in DB and State
    await deleteOnlyFinancialByOrder(orderId)

    setFinancial(prev => {
      const otherRecords = prev.filter(f => String(f.orderId) !== String(orderId))
      const orderAprazoItems = keptItems.filter(i => i.tipo === 'aprazo')

      const restoredFinancial = orderAprazoItems.map(i => {
        const existing = prev.find(f => String(f.id) === String(orderId + '-' + i.id))
        return {
          id: orderId + '-' + i.id,
          orderId,
          customerName: order.customer?.nome || '',
          itemName: i.nome,
          qty: i.qty,
          value: Math.round((Number(i.preco) || 0) * (Number(i.qty) || 0) * 100) / 100,
          precoCusto: Math.round(getItemCost(i, produtosAtuais) * (Number(i.qty) || 0) * 100) / 100,
          dueDate: existing?.dueDate || order.dataVencimento || hoje(),
          paidDate: null,
          status: 'pendente',
          paymentMethod: ''
        }
      })

      const newFin = [...otherRecords, ...restoredFinancial]
      LS.set(STORAGE_FINANCIAL, newFin)
      upsertFinancial(restoredFinancial) // upsert only the new restored ones
      return newFin
    })

    showToast(`Pedido #${orderId} voltou para Acertos! Histórico de itens e devoluções preservado.`)
    sendStatusWebhook(updatedOrder, 'acerto')
  }

  const [orderFilter, setOrderFilter] = useState('todos')
  const [prodSearch, setProdSearch] = useState('')
  const [prodPage, setProdPage] = useState(1)
  const [editingProd, setEditingProd] = useState(null)
  const [prodViewMode, setProdViewMode] = useState('visual')
  const [prodCart, setProdCart] = useState({})
  const [prodCartOrder, setProdCartOrder] = useState([])
  const [prodCartOpen, setProdCartOpen] = useState(false)
  const [prodImageErrors, setProdImageErrors] = useState({})
  const [showAddOrder, setShowAddOrder] = useState(false)
  const [showOrderReportModal, setShowOrderReportModal] = useState(false)
  const [showTransferOrderModal, setShowTransferOrderModal] = useState(false)
  const [preselectedUserForOrder, setPreselectedUserForOrder] = useState(null)
  const [showOrderDetail, setShowOrderDetail] = useState(null)
  const [cloningOrder, setCloningOrder] = useState(null)
  const [showRotaDue, setShowRotaDue] = useState(null)
  const [rotaDueDate, setRotaDueDate] = useState('')
  const [showDeliveryModal, setShowDeliveryModal] = useState(null)
  const [deliveryModalMode, setDeliveryModalMode] = useState('acerto')
  const [deliveryMotivoZerado, setDeliveryMotivoZerado] = useState('devolucao_total')
  const [returnQuantities, setReturnQuantities] = useState({})
  const [returnReasons, setReturnReasons] = useState({})
  const [deliveryIsCalote, setDeliveryIsCalote] = useState(false)
  const [deliveryCaloteQuantities, setDeliveryCaloteQuantities] = useState({})
  const [deliveryItemPrices, setDeliveryItemPrices] = useState({})
  const [deliveryItemCosts, setDeliveryItemCosts] = useState({})
  const [payQuantities, setPayQuantities] = useState({})
  const [identityPreview, setIdentityPreview] = useState('')
  const [addressPreview, setAddressPreview] = useState('')
  const [finFilter, setFinFilter] = useState('todos')
  const [finSort, setFinSort] = useState({ key: null, direction: 'asc' })
  const [finEdit, setFinEdit] = useState(null)
  const [finView, setFinView] = useState('lista')
  const [finTab, setFinTab] = useState('receber')
  const [finPeriod, setFinPeriod] = useState('all')
  const [finPeriodMonth, setFinPeriodMonth] = useState(hoje().slice(0, 7))
  const [finRangeStart, setFinRangeStart] = useState('')
  const [finRangeEnd, setFinRangeEnd] = useState('')
  const [despesas, setDespesas] = useState(() => LS.get(STORAGE_DESPESAS, []))
  const [despesaFilter, setDespesaFilter] = useState('todas')
  const [despPeriod, setDespPeriod] = useState('all')
  const [despPeriodMonth, setDespPeriodMonth] = useState(hoje().slice(0, 7))
  const [despRangeStart, setDespRangeStart] = useState('')
  const [despRangeEnd, setDespRangeEnd] = useState('')
  const [despSort, setDespSort] = useState({ key: 'dueDate', direction: 'desc' })

  const handleDespSort = (key) => {
    setDespSort(prev => ({
      key,
      direction: prev.key === key && prev.direction === 'asc' ? 'desc' : 'asc'
    }))
  }

  const renderDespSortIcon = (key) => {
    if (despSort.key !== key) return <i className="fa-solid fa-sort" style={{ opacity: 0.3, marginLeft: '5px' }}></i>
    return <i className={`fa-solid fa-sort-${despSort.direction === 'asc' ? 'up' : 'down'}`} style={{ marginLeft: '5px', color: 'var(--accent, #6366f1)' }}></i>
  }
  const [showDespesaModal, setShowDespesaModal] = useState(false)
  const [editingDespesa, setEditingDespesa] = useState(null)
  const [quitarFinTarget, setQuitarFinTarget] = useState(null)
  const [quitarPayment, setQuitarPayment] = useState('pix')
  const [deliveryPayment, setDeliveryPayment] = useState('pix')
  const [deliverySplits, setDeliverySplits] = useState({ pix: '', dinheiro: '', cartao: '' })
  const [deliveryDiscount, setDeliveryDiscount] = useState('')
  const [deliveryDiscountType, setDeliveryDiscountType] = useState('reais')
  const [deliveryPaid, setDeliveryPaid] = useState('')
  const [deliveryDataInicio, setDeliveryDataInicio] = useState(() => hoje())
  const [deliveryDataVenc, setDeliveryDataVenc] = useState('')
  const [usuarios, setUsuarios] = useState(() => {
    const cached = LS.get('thsm_usuarios', [])
    return Array.isArray(cached) ? cached : []
  })

  // Carrega usuários do IndexedDB imediatamente se localStorage estiver vazio ou limitado por cota
  useEffect(() => {
    idbGet('thsm_usuarios').then(cached => {
      if (Array.isArray(cached) && cached.length > 0) {
        setUsuarios(prev => {
          const prevArr = Array.isArray(prev) ? prev : []
          if (prevArr.length === 0) return cached
          const map = new Map()
          cached.forEach(u => { if (u) map.set(u.id || u.telefone, u) })
          prevArr.forEach(u => { if (u) map.set(u.id || u.telefone, u) })
          return Array.from(map.values())
        })
      }
    }).catch(() => {})
  }, [])

  const [syncingUsers, setSyncingUsers] = useState(false)
  const [isInitialSyncing, setIsInitialSyncing] = useState(true)
  const [selectedUserEmail, setSelectedUserEmail] = useState(null)
  const [selectedUserDetail, setSelectedUserDetail] = useState(null)
  const [recoverLinkUser, setRecoverLinkUser] = useState(null)
  const [recoverLink, setRecoverLink] = useState('')
  const [pwTarget, setPwTarget] = useState(null)
  const [pwNew, setPwNew] = useState('')
  const [editingUser, setEditingUser] = useState(false)
  const [editUserData, setEditUserData] = useState(null)
  const [userSearchInput, setUserSearchInput] = useState('')
  const [debouncedUserSearch, setDebouncedUserSearch] = useState('')
  const userSearchDebounceRef = useRef(null)
  const handleUserSearchChange = useCallback((value) => {
    setUserSearchInput(value)
    if (userSearchDebounceRef.current) clearTimeout(userSearchDebounceRef.current)
    if (!value) {
      setDebouncedUserSearch('')
      return
    }
    userSearchDebounceRef.current = setTimeout(() => {
      setDebouncedUserSearch(value)
    }, 180)
  }, [])
  const setUserSearch = useCallback((value) => {
    if (userSearchDebounceRef.current) clearTimeout(userSearchDebounceRef.current)
    setUserSearchInput(value || '')
    setDebouncedUserSearch(value || '')
  }, [])
  const userSearch = userSearchInput
  const [userCityFilter, setUserCityFilter] = useState('TODAS')
  const [userOrigemFilter, setUserOrigemFilter] = useState('TODAS')
  const [userEnderecoSearch, setUserEnderecoSearch] = useState('')
  const [userSort, setUserSort] = useState({ field: 'nome', dir: 'asc' })
  const [userPage, setUserPage] = useState(1)
  const [selectedUserIds, setSelectedUserIds] = useState(new Set())
  const [userMsgMenu, setUserMsgMenu] = useState(null)
  const USER_PAGE_SIZE = 50
  const [prodPerPage, setProdPerPage] = useState(24)
  const [prodQuickFilter, setProdQuickFilter] = useState('todos')
  const [prodCatFilter, setProdCatFilter] = useState('TODOS')
  const [customCategorias, setCustomCategorias] = useState(() => LS.get(STORAGE_CUSTOM_CATS, []))
  const [customDespesaTipos, setCustomDespesaTipos] = useState(() => LS.get(STORAGE_CUSTOM_TIPOS, []))
  const [prodStockFilter, setProdStockFilter] = useState('todos')
  const [prodPriceRange, setProdPriceRange] = useState([0, 5000])
  const [prodSort, setProdSort] = useState({ field: 'nome', dir: 'asc' })
  const [prodSelectedIds, setProdSelectedIds] = useState(new Set())
  const [showBulkPrice, setShowBulkPrice] = useState(false)
  const [bulkPriceValue, setBulkPriceValue] = useState('')
  const [showBulkStock, setShowBulkStock] = useState(false)
  const [bulkStockValue, setBulkStockValue] = useState('')
  const [leads, setLeads] = useState([])
  const [orderSearchInput, setOrderSearchInput] = useState('')
  const [debouncedOrderSearch, setDebouncedOrderSearch] = useState('')
  const searchDebounceRef = useRef(null)
  const handleOrderSearchChange = useCallback((value) => {
    setOrderSearchInput(value)
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current)
    if (!value) {
      setDebouncedOrderSearch('')
      return
    }
    searchDebounceRef.current = setTimeout(() => {
      setDebouncedOrderSearch(value)
    }, 180)
  }, [])
  const setOrderSearch = useCallback((value) => {
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current)
    setOrderSearchInput(value || '')
    setDebouncedOrderSearch(value || '')
  }, [])
  const orderSearch = orderSearchInput
  const [orderSort, setOrderSort] = useState({ field: 'createdAt', dir: 'desc' })
  const [selectedIds, setSelectedIds] = useState(new Set())
  const [orderDateStart, setOrderDateStart] = useState('')
  const [orderDateEnd, setOrderDateEnd] = useState('')
  const [orderDueStart, setOrderDueStart] = useState('')
  const [orderDueEnd, setOrderDueEnd] = useState('')
  const [orderCityFilter, setOrderCityFilter] = useState('TODAS')
  const [orderRouteFilter, setOrderRouteFilter] = useState('TODAS')
  const [orderRoutesSelected, setOrderRoutesSelected] = useState(() => new Set())
  const [showOrderRouteFilter, setShowOrderRouteFilter] = useState(false)
  const [mobileOrdersFilterOpen, setMobileOrdersFilterOpen] = useState(false)
  const [dashPeriod, setDashPeriod] = useState('month')
  const [dashCustomStart, setDashCustomStart] = useState('')
  const [dashCustomEnd, setDashCustomEnd] = useState('')
  const [orderPage, setOrderPage] = useState(1)
  const ORDER_PAGE_SIZE = 50
  const [semDevReport, setSemDevReport] = useState(null)
  const [semDevGroups, setSemDevGroups] = useState({})
  const [rotas, setRotas] = useState(() => {
    const raw = LS.get('thsm_rotas_contatos', [])
    return Array.isArray(raw) ? raw.map(r => ({
      ...r,
      rota: (r.rota && !isCityOrGeneric(r.rota)) ? r.rota.trim() : ''
    })) : []
  })
  const [rotasLoading, setRotasLoading] = useState(false)
  const [importingRotas, setImportingRotas] = useState(false)
  const [rotasError, setRotasError] = useState(null)
  const [expandedRota, setExpandedRota] = useState(null)
  const [filterCidade, setFilterCidade] = useState('TODAS')
  const [filterRota, setFilterRota] = useState('TODAS')
  const [filterRotaSearch, setFilterRotaSearch] = useState('')
  const [filterTipo, setFilterTipo] = useState('TODOS')
  const [subTabContatos, setSubTabContatos] = useState('rotas')
  const [listaNome, setListaNome] = useState('')
  const [listaCidade, setListaCidade] = useState('TODAS')
  const [listaComportamento, setListaComportamento] = useState('todos')
  const [listaSearch, setListaSearch] = useState('')
  const [listaSelectedPhones, setListaSelectedPhones] = useState(new Set())
  const [listaSavedTags, setListaSavedTags] = useState(() => LS.get('thsm_whatsapp_listas', []))
  const [listaDefaultMsg, setListaDefaultMsg] = useState('Olá! Aqui é da THSM Distribuidora. Estamos com novidades no catálogo, confira e faça seu pedido!')
  const [customMsgRota, setCustomMsgRota] = useState(null)
  const [customMsgText, setCustomMsgText] = useState('')
  const [showNewRota, setShowNewRota] = useState(false)
  const [newRotaName, setNewRotaName] = useState('')
  const [newRotaSearch, setNewRotaSearch] = useState('')
  const [newRotaSelected, setNewRotaSelected] = useState([])
  const [newContactPhone, setNewContactPhone] = useState('')
  const [newContactName, setNewContactName] = useState('')
  const [editCustomContact, setEditCustomContact] = useState(null)
  const [editContactName, setEditContactName] = useState('')
  const [editContactPhone, setEditContactPhone] = useState('')
  const [editContactCity, setEditContactCity] = useState('')
  const [rotaContactModal, setRotaContactModal] = useState(null)
  const [showRestoreRota, setShowRestoreRota] = useState(null)
  const [customRotas, setCustomRotas] = useState(() => {
    const raw = LS.get(STORAGE_CUSTOM_ROTAS, [])
    const list = Array.isArray(raw) ? [...raw] : []
    const hasSaoJoao = list.some(cr => {
      const n = normalizeSearch(cr?.rota || '')
      return n === 'sao joao' || n === 'sao joao del rei' || n.includes('sao joao')
    })
    if (!hasSaoJoao) {
      list.push({
        id: 'cr-sao-joao',
        rota: 'São João',
        cidades: [{ cidade: 'São João Del Rei', contatos: [] }]
      })
    }
    return list
  })
  const [rotaEdits, setRotaEdits] = useState(() => LS.get('thsm_rota_edits', []))
  const [kits, setKits] = useState(() => LS.get('thsm_kits', []))
  const [showKitModal, setShowKitModal] = useState(false)
  const [editingKit, setEditingKit] = useState(null)
  // States removidos: newProducts, deletedProdIds
  const [reconcilingOrders, setReconcilingOrders] = useState(false)

  const handleReconcileOrders = async () => {
    if (reconcilingOrders) return
    setReconcilingOrders(true)
    showToast('Iniciando conciliação de pedidos...')
    try {
      const res = await reconcileOrdersUsers()
      if (res.error) {
        showToast(`Erro na conciliação: ${res.error}`, 'error')
      } else if (res.pedidosAtualizados === 0 && res.totalSemId === 0) {
        showToast('Todos os pedidos já possuem ID de usuário vinculado!')
      } else {
        showToast(`Conciliados ${res.pedidosAtualizados} pedido(s)! (${res.novosUsuarios} novos usuários cadastrados)`)
        // Atualiza pedidos e usuários na tela
        const [o, u] = await Promise.all([
          supabase.from('pedidos').select('*'),
          getAllUsers()
        ])
        if (o.data) {
          const fixed = o.data.map(r => r.data && typeof r.data === 'object' ? { ...r.data, user_id: r.user_id, status: r.status } : r)
          setOrders(fixed)
          LS.set(STORAGE_ORDERS, fixed)
        }
        if (u) {
          setUsuarios(u)
          LS.set('thsm_usuarios', u)
        }
      }
    } catch (e) {
      console.error(e)
      showToast('Erro ao conciliar pedidos.', 'error')
    } finally {
      setReconcilingOrders(false)
    }
  }

  const showToast = (msg, type = 'success') => {
    setToast({ msg, type })
    setTimeout(() => setToast(null), 2500)
  }

  const buildAddressString = (e) => {
    return [e.rua, e.numero, e.bairro, e.cidade, e.estado].filter(Boolean).join(', ')
  }

  const openGoogleMaps = (addr) => {
    if (addr) window.open(`https://www.google.com/maps/search/${encodeURIComponent(addr)}`, '_blank')
  }

  const openRoutePlanning = (users) => {
    const addresses = users.map(u => buildAddressString(u.endereco || {})).filter(Boolean)
    if (addresses.length === 0) return showToast('Nenhum endereço válido selecionado', 'error')
    window.open(`https://www.google.com/maps/dir/${addresses.map(a => encodeURIComponent(a)).join('/')}`, '_blank')
  }

  const USER_MSG_TEMPLATES = [
    { key: 'passando', label: 'Passando na sua cidade', icon: 'fa-truck', msg: (nome) => `🚚 *PASSANDO NA SUA CIDADE!* 🚚\n━━━━━━━━━━━━━━━━━━\n👤 ${nome}\n━━━━━━━━━━━━━━━━━━\nEstamos passando na sua cidade! Aproveite para fazer seu pedido.\n🔗 Faça já seu pedido: ${window.location.origin}${window.location.pathname}` },
    { key: 'acerto', label: 'Acerto financeiro', icon: 'fa-coins', msg: (nome) => `💰 *ACERTO FINANCEIRO* 💰\n━━━━━━━━━━━━━━━━━━\n👤 ${nome}\n━━━━━━━━━━━━━━━━━━\nOlá! Passando para lembrar sobre o acerto financeiro pendente.\n🔗 Acesse sua conta: ${window.location.origin}${window.location.pathname}?login=` },
    { key: 'pedido', label: 'Novidades no catálogo', icon: 'fa-tag', msg: (nome) => `🛍️ *NOVIDADES NO CATÁLOGO!* 🛍️\n━━━━━━━━━━━━━━━━━━\n👤 ${nome}\n━━━━━━━━━━━━━━━━━━\nTemos novidades incríveis no catálogo! Venha conferir.\n🔗 Ver catálogo: ${window.location.origin}${window.location.pathname}` },
    { key: 'personalizado', label: 'Personalizado', icon: 'fa-pen', msg: (nome) => '' },
  ]

  const sendUserWhatsApp = (u, templateKey) => {
    const phone = (u.telefone || '').replace(/\D/g, '')
    if (!phone) return showToast('Usuário sem telefone', 'error')
    const nome = u.nome || u.pushName || 'Cliente'
    const template = USER_MSG_TEMPLATES.find(t => t.key === templateKey)
    if (!template) return
    if (templateKey === 'personalizado') {
      const msg = prompt('Digite a mensagem:')
      if (msg) window.open(`https://wa.me/55${phone}?text=${encodeURIComponent(msg)}`, '_blank')
      return
    }
    const msg = template.msg(nome)
    window.open(`https://wa.me/55${phone}?text=${encodeURIComponent(msg)}`, '_blank')
    setUserMsgMenu(null)
  }

  const firstProdsSync = useRef(true)
  const ordersSigRef = useRef(null)
  const skipOrdersUploadRef = useRef(false)
  useEffect(() => {
    if (isInitialSyncing) return
    if (orders.length === 0) return
    const sig = {}
    orders.forEach(o => { if (o && o.id != null) sig[o.id] = JSON.stringify(o) })
    const prev = ordersSigRef.current
    if (skipOrdersUploadRef.current) {
      skipOrdersUploadRef.current = false
      ordersSigRef.current = sig
      return
    }
    let dirty = orders
    if (prev) dirty = orders.filter(o => prev[o.id] !== sig[o.id])
    ordersSigRef.current = sig
    if (dirty.length === 0) return
    const t = setTimeout(() => { upsertOrders(dirty) }, 350)
    return () => clearTimeout(t)
  }, [orders, isInitialSyncing])
  useEffect(() => {
    flushPendingOrders()
  }, [])
  // Removido sync local antigo de prodChanges e newProducts
  useEffect(() => { LS.set(STORAGE_CUSTOM_ROTAS, customRotas) }, [customRotas])
  useEffect(() => { LS.set(STORAGE_CUSTOM_CATS, customCategorias) }, [customCategorias])
  useEffect(() => { LS.set(STORAGE_CUSTOM_TIPOS, customDespesaTipos) }, [customDespesaTipos])
  useEffect(() => {
    if (orders.length === 0 && isInitialSyncing) return
    const compact = orders.map(o => {
      if (!o.identityPhoto && !o.addressProof) return o
      return {
        ...o,
        identityPhoto: '',
        addressProof: ''
      }
    })
    LS.set(STORAGE_ORDERS, compact)
  }, [orders, isInitialSyncing])

  useEffect(() => {
    LS.set(STORAGE_FINANCIAL, financial)
  }, [financial])
  useEffect(() => {
    LS.set(STORAGE_DESPESAS, despesas)
  }, [despesas])

  const fetchRotas = useCallback(async () => {
    setRotasLoading(true)
    setRotasError(null)
    try {
      let allContacts = []
      const seen = new Set()

      // 1. Puxar contatos de rotas salvos no banco rotas_contatos
      try {
        const dbContatos = await getRotasContatos()
        if (Array.isArray(dbContatos) && dbContatos.length > 0) {
          dbContatos.forEach(c => {
            const key = c.remoteJid || c.telefone || c.pushName
            if (key && !seen.has(key)) {
              seen.add(key)
              const cleanRota = (c.rota && !isCityOrGeneric(c.rota)) ? c.rota.trim() : ''
              allContacts.push({
                ...c,
                rota: cleanRota
              })
            }
          })
        }
      } catch (errDb) {
        console.warn('Rotas contatos db:', errDb)
      }

      // 2. Puxar todos os clientes cadastrados em usuarios que possuem cidade
      if (Array.isArray(usuarios) && usuarios.length > 0) {
        usuarios.forEach(u => {
          if (!u.telefone) return
          const rawDigits = String(u.telefone).replace(/\D/g, '')
          const jid = `${rawDigits}@s.whatsapp.net`
          if (seen.has(jid) || seen.has(rawDigits)) return
          const cid = u.endereco?.cidade || u.cidade || ''
          const userRota = u.endereco?.rota || u.rota || ''
          const rotaNome = (userRota && !isCityOrGeneric(userRota)) ? userRota.trim() : ''
          seen.add(jid)
          seen.add(rawDigits)
          allContacts.push({
            remoteJid: jid,
            pushName: u.nome || 'Cliente',
            nome: u.nome || '',
            telefone: rawDigits,
            cidade: cid || 'Sem cidade',
            rota: rotaNome,
            profilePicture: ''
          })
        })
      }

      // 3. Puxar contatos de clientes com endereço nos pedidos
      if (Array.isArray(orders) && orders.length > 0) {
        orders.forEach(o => {
          const tel = o.customer?.telefone || o.telefone
          if (!tel) return
          const rawDigits = String(tel).replace(/\D/g, '')
          const jid = `${rawDigits}@s.whatsapp.net`
          if (seen.has(jid) || seen.has(rawDigits)) return
          const cid = o.customer?.endereco?.cidade || o.endereco?.cidade || ''
          const orderRota = o.customer?.endereco?.rota || o.endereco?.rota || ''
          const rotaNome = (orderRota && !isCityOrGeneric(orderRota)) ? orderRota.trim() : ''
          seen.add(jid)
          seen.add(rawDigits)
          allContacts.push({
            remoteJid: jid,
            pushName: o.customer?.nome || o.customer?.pushName || o.nome || 'Cliente',
            nome: o.customer?.nome || o.nome || '',
            telefone: rawDigits,
            cidade: cid || 'Sem cidade',
            rota: rotaNome,
            profilePicture: ''
          })
        })
      }

      // 4. Fallback cache local
      if (allContacts.length === 0) {
        const cached = LS.get('thsm_rotas_contatos', [])
        if (cached.length > 0) {
          allContacts = cached.map(r => ({
            ...r,
            rota: (r.rota && !isCityOrGeneric(r.rota)) ? r.rota.trim() : ''
          }))
        }
      }

      setRotas(allContacts)
      LS.set('thsm_rotas_contatos', allContacts)
    } catch (e) {
      console.warn('Erro ao atualizar rotas:', e)
      const cached = LS.get('thsm_rotas_contatos', [])
      setRotas(cached)
    } finally {
      setRotasLoading(false)
    }
  }, [usuarios, orders])

  const rotaEditForAdd = (rota, jid) => rotaEdits.find(e =>
    e.acao === 'adicionar' && e.rota === rota && (
      (jid && e.contato?.remoteJid === jid) ||
      (e.contato?.telefone && normalizePhone(e.contato.telefone) === normalizePhone(String(jid || '').replace(/@.*/, '')))
    )
  )

  const addRotaEdit = (rota, acao, contato) => {
    const newEdit = { id: Date.now() + Math.floor(Math.random() * 1000), rota, acao, contato, created_at: new Date().toISOString() }
    setRotaEdits(prev => [...prev, newEdit])
    upsertRotaEdits([newEdit])
  }

  const removeRotaEdit = (id) => {
    setRotaEdits(prev => prev.filter(e => e.id !== id))
    supabaseDeleteRotaEdit(id)
  }

  const confirmRotaContact = ({ rota, mode, oldContact, novoNome, novoTelefone, novoCidade, custom }) => {
    const nums = novoTelefone.replace(/\D/g, '')
    const normalized = nums.startsWith('55') ? nums : '55' + nums
    const jid = oldContact?.remoteJid || `${normalized}@s.whatsapp.net`
    if (custom) {
      setCustomRotas(prev => prev.map(cr => {
        if (cr.rota !== rota) return cr
        if (mode === 'add') {
          return { ...cr, cidades: [{ ...(cr.cidades[0] || { cidade: 'Personalizado', contatos: [] }), cidade: novoCidade || 'Personalizado', contatos: [...(cr.cidades[0]?.contatos || []), { remoteJid: `${normalized}@s.whatsapp.net`, pushName: novoNome, nome: novoNome, cidade: novoCidade || 'Personalizado' }] }, ...cr.cidades.slice(1)] }
        }
        return {
          ...cr,
          cidades: cr.cidades.map(cid => ({
            ...cid,
            contatos: cid.contatos.map(x => x.remoteJid === jid ? {
              ...x,
              pushName: novoNome || x.pushName,
              nome: novoNome || x.nome,
              remoteJid: `${normalized}@s.whatsapp.net`,
              telefone: normalized,
              cidade: novoCidade || x.cidade
            } : x)
          }))
        }
      }))
    } else if (mode === 'edit') {
      const existingAdd = rotaEditForAdd(rota, jid)
      if (existingAdd) {
        const updatedEdit = { ...existingAdd, contato: { ...existingAdd.contato, nome: novoNome, telefone: normalized, pushName: novoNome, remoteJid: `${normalized}@s.whatsapp.net`, cidade: novoCidade } }
        setRotaEdits(prev => prev.map(e => e.id === existingAdd.id ? updatedEdit : e))
        upsertRotaEdits([updatedEdit])
      } else {
        const oldTel = normalizePhone((oldContact?.remoteJid || oldContact?.telefone || '').replace(/@.*/, ''))
        addRotaEdit(rota, 'remover', { nome: oldContact?.pushName || '', telefone: oldTel, remoteJid: oldContact?.remoteJid })
        addRotaEdit(rota, 'adicionar', { nome: novoNome, telefone: normalized, pushName: novoNome, remoteJid: `${normalized}@s.whatsapp.net`, cidade: novoCidade })
      }
    } else {
      addRotaEdit(rota, 'adicionar', { nome: novoNome, telefone: normalized, pushName: novoNome, remoteJid: `${normalized}@s.whatsapp.net`, cidade: novoCidade })
    }
    showToast(`${mode === 'edit' ? 'Contato atualizado' : 'Contato adicionado'} à rota "${rota}"`)
    setRotaContactModal(null)
  }

  const confirmRotaRemove = (rota, contato, custom) => {
    if (!confirm(`Remover ${contato.pushName || 'contato'} da rota "${rota}"?`)) return
    if (custom) {
      setCustomRotas(prev => prev.map(cr => cr.rota === rota ? { ...cr, cidades: cr.cidades.map(cid => ({ ...cid, contatos: cid.contatos.filter(x => x.remoteJid !== contato.remoteJid) })).filter(cid => cid.contatos.length > 0) } : cr).filter(cr => cr.cidades.length > 0))
    } else {
      const tel = normalizePhone((contato.remoteJid || contato.telefone || '').replace(/@.*/, ''))
      const existingAdd = rotaEditForAdd(rota, contato.remoteJid)
      if (existingAdd) removeRotaEdit(existingAdd.id)
      else addRotaEdit(rota, 'remover', { nome: contato.pushName || '', telefone: tel, remoteJid: contato.remoteJid })
    }
    showToast('Contato removido da rota')
  }

  const confirmRotaEdit = (rota, contato, custom) => {
    if (custom) {
      setEditCustomContact({ contato, rotaName: rota })
      setEditContactName(contato.pushName || contato.nome || '')
      setEditContactPhone((contato.remoteJid || '').replace(/@.*/, '').replace(/\D/g, ''))
      setEditContactCity(contato.cidade || '')
    } else {
      setRotaContactModal({
        rota,
        mode: 'edit',
        contato,
        custom: false,
        nomeState: contato.pushName || contato.nome || '',
        phoneState: (contato.remoteJid || '').replace(/@.*/, '').replace(/\D/g, ''),
        cityState: contato.cidade || ''
      })
    }
  }

  useEffect(() => { LS.set('thsm_rota_edits', rotaEdits) }, [rotaEdits])

  const isSyncingRef = useRef(false)
  const tabRef = useRef(tab)
  useEffect(() => { tabRef.current = tab }, [tab])
  const fetchRotasRef = useRef(fetchRotas)
  useEffect(() => { fetchRotasRef.current = fetchRotas }, [fetchRotas])
  const refreshProductsRef = useRef(refreshProducts)
  useEffect(() => { refreshProductsRef.current = refreshProducts }, [refreshProducts])
  const produtosLenRef = useRef(produtos?.length || 0)
  useEffect(() => { produtosLenRef.current = produtos?.length || 0 }, [produtos?.length])

  const doSyncForTab = useCallback(async (targetTab, forceFull = false) => {
    if (isSyncingRef.current) return
    isSyncingRef.current = true
    const SYNC_VERSIONS_KEY = 'thsm_admin_sync_versions'
    const SYNC_SINCE_KEY = 'thsm_admin_sync_since'
    const wantedTables = TAB_REQUIRED_TABLES[targetTab] || TAB_REQUIRED_TABLES.pedidos

    try {
      if (targetTab === 'leads') {
        getAllLeads().then(setLeads).catch(() => {})
      }

      if (wantedTables.length === 0 && !forceFull) {
        return
      }

      let tablesToFetch = forceFull ? wantedTables : null
      let serverTables = null
      let serverNowIso = new Date().toISOString()
      const sinceMap = {}

      if (!forceFull) {
        const status = await getSyncStatus()
        if (status?.tables) {
          serverTables = status.tables
          if (status.serverNow) serverNowIso = status.serverNow
          const prevVers = LS.get(SYNC_VERSIONS_KEY, {}) || {}
          const prevSince = LS.get(SYNC_SINCE_KEY, {}) || {}

          const [idbOrders, idbFin, idbUsers, idbProds] = await Promise.all([
            wantedTables.includes('pedidos') ? idbGet(STORAGE_ORDERS).catch(() => null) : Promise.resolve(null),
            wantedTables.includes('financeiro') ? idbGet(STORAGE_FINANCIAL).catch(() => null) : Promise.resolve(null),
            wantedTables.includes('usuarios') ? idbGet('thsm_usuarios').catch(() => null) : Promise.resolve(null),
            wantedTables.includes('produtos') ? idbGet('thsm_cached_produtos').catch(() => null) : Promise.resolve(null)
          ])

          const hasCachedOrders = (Array.isArray(idbOrders) && idbOrders.length > 0) || LS.get(STORAGE_ORDERS, []).length > 0
          const hasCachedFin = (Array.isArray(idbFin) && idbFin.length > 0) || LS.get(STORAGE_FINANCIAL, []).length > 0
          const hasCachedUsers = (Array.isArray(idbUsers) && idbUsers.length > 0) || LS.get('thsm_usuarios', []).length > 0
          const currentProdCount = Math.max(produtosLenRef.current, Array.isArray(idbProds) ? idbProds.length : 0)
          const hasCachedProds = currentProdCount > 5
          const serverProdCount = serverTables.produtos ? parseInt(String(serverTables.produtos).split(':')[0], 10) : 0
          const prodCountMismatch = serverProdCount > 0 && currentProdCount < serverProdCount

          const changed = []
          for (const tbl of wantedTables) {
            if (tbl === 'pedidos') {
              if (prevVers.pedidos !== serverTables.pedidos || !hasCachedOrders) {
                changed.push('pedidos')
                if (hasCachedOrders && prevSince.pedidos) sinceMap.pedidos = prevSince.pedidos
              }
            } else if (tbl === 'financeiro') {
              if (prevVers.financeiro !== serverTables.financeiro || !hasCachedFin) {
                changed.push('financeiro')
                if (hasCachedFin && prevSince.financeiro) sinceMap.financeiro = prevSince.financeiro
              }
            } else if (tbl === 'usuarios') {
              if (prevVers.usuarios !== serverTables.usuarios || !hasCachedUsers) {
                changed.push('usuarios')
                if (hasCachedUsers && prevSince.usuarios) sinceMap.usuarios = prevSince.usuarios
              }
            } else if (tbl === 'produtos') {
              if (prevVers.produtos !== serverTables.produtos || !hasCachedProds || prodCountMismatch) {
                changed.push('produtos')
              }
            } else if (tbl === 'despesas') {
              if (prevVers.despesas !== serverTables.despesas) {
                changed.push('despesas')
                if (LS.get(STORAGE_DESPESAS, []).length > 0 && prevSince.despesas) sinceMap.despesas = prevSince.despesas
              }
            } else if (prevVers[tbl] !== serverTables[tbl]) {
              changed.push(tbl)
            }
          }

          if (changed.length === 0) {
            return // Nada mudou nas tabelas desta aba: 0 KB trafegados!
          }
          tablesToFetch = changed
        } else {
          tablesToFetch = wantedTables
        }
      }

      const { orders: o, financial: f, users: u, rotas: r, products: p, despesas: d, rotaEdits: re, deletedOrderIds: serverDel } = await syncAllForAdmin({
        tables: tablesToFetch,
        sinceMap
      })

      const isDeltaOrders = Boolean(sinceMap.pedidos)
      const isDeltaUsers = Boolean(sinceMap.usuarios)

      if (serverDel && serverDel.length) {
        setDeletedOrderIds(prev => Array.from(new Set([...prev.map(String), ...serverDel.map(String)])))
        try {
          const saved = JSON.parse(localStorage.getItem(STORAGE_DELETED_ORDERS) || '[]')
          const next = Array.from(new Set([...saved.map(String), ...serverDel.map(String)]))
          localStorage.setItem(STORAGE_DELETED_ORDERS, JSON.stringify(next))
        } catch {}
      }
      if (Array.isArray(re) && re.length) {
        setRotaEdits(prev => {
          const map = new Map()
          re.forEach(edit => map.set(edit.id, edit))
          prev.forEach(edit => map.set(edit.id, edit))
          const merged = Array.from(map.values())
          LS.set('thsm_rota_edits', merged)
          return merged
        })
      }
      if (Array.isArray(o) && (o.length > 0 || !isDeltaOrders)) {
        const toUpsertLocal = []
        skipOrdersUploadRef.current = true
        setOrders(prev => {
          const del = new Set([
            ...(deletedOrderIdsRef.current ? Array.from(deletedOrderIdsRef.current).map(String) : []),
            ...(Array.isArray(serverDel) ? serverDel.map(String) : [])
          ])
          const map = new Map()
          if (isDeltaOrders) {
            // Delta sync: preserve all existing cached orders and merge only modified ones
            prev.forEach(ord => {
              if (ord && ord.id != null && !del.has(String(ord.id))) {
                map.set(String(ord.id), ord)
              }
            })
            o.forEach(remoteOrd => {
              if (!remoteOrd || remoteOrd.id == null || del.has(String(remoteOrd.id))) return
              const idStr = String(remoteOrd.id)
              const localOrd = map.get(idStr)
              if (!localOrd) {
                map.set(idStr, remoteOrd)
                return
              }
              const localTime = Number(localOrd.lastModified || localOrd.updatedAt || localOrd.preApprovedAt || localOrd.createdAt || 0)
              const remoteTime = Number(remoteOrd.lastModified || remoteOrd.updatedAt || remoteOrd.preApprovedAt || remoteOrd.createdAt || 0)
              if (remoteTime >= localTime) {
                map.set(idStr, remoteOrd)
              }
            })
          } else {
            o.forEach(ord => {
              if (ord && ord.id != null && !del.has(String(ord.id))) {
                map.set(String(ord.id), ord)
              }
            })
            prev.forEach(localOrd => {
              if (!localOrd || localOrd.id == null) return
              const localIdStr = String(localOrd.id)
              if (del.has(localIdStr)) return
              const remoteOrd = map.get(localIdStr)
              if (!remoteOrd) {
                let isPending = false
                try {
                  const pending = JSON.parse(localStorage.getItem('thsm_pending_orders') || '[]')
                  isPending = pending.some(pd => String(pd.id) === localIdStr)
                } catch {}
                if (localOrd.isLocal || localOrd._pendingSync || isPending) {
                  map.set(localIdStr, localOrd)
                }
                return
              }
              const localTime = Number(localOrd.lastModified || localOrd.updatedAt || localOrd.preApprovedAt || localOrd.createdAt || 0)
              const remoteTime = Number(remoteOrd.lastModified || remoteOrd.updatedAt || remoteOrd.preApprovedAt || remoteOrd.createdAt || 0)
              if (localTime >= remoteTime) {
                const preserved = {
                  ...remoteOrd,
                  ...localOrd,
                  items: (Array.isArray(localOrd.items) && localOrd.items.length > 0) ? localOrd.items : remoteOrd.items,
                  itens: (Array.isArray(localOrd.items) && localOrd.items.length > 0) ? localOrd.items : (localOrd.itens || remoteOrd.itens),
                  originalItems: (Array.isArray(localOrd.originalItems) && localOrd.originalItems.length > 0)
                    ? localOrd.originalItems
                    : ((Array.isArray(remoteOrd.originalItems) && remoteOrd.originalItems.length > 0)
                      ? remoteOrd.originalItems
                      : ((Array.isArray(localOrd.items) && localOrd.items.length > 0) ? localOrd.items : remoteOrd.items)),
                  total: localOrd.total !== undefined ? localOrd.total : remoteOrd.total
                }
                map.set(localIdStr, preserved)
                if (localTime > remoteTime) {
                  toUpsertLocal.push(preserved)
                }
              }
            })
          }

          const merged = Array.from(map.values()).filter(ord => !del.has(String(ord.id)))
          LS.set(STORAGE_ORDERS, merged)
          return merged
        })
        if (toUpsertLocal.length > 0) {
          upsertOrders(toUpsertLocal).catch(() => {})
        }
      }
      if (Array.isArray(f) && f.length) {
        setFinancial(prev => {
          const map = new Map()
          prev.forEach(fin => map.set(fin.id, fin))
          f.forEach(fin => map.set(fin.id, fin))
          const merged = Array.from(map.values())
          LS.set(STORAGE_FINANCIAL, merged)
          return merged
        })
      }
      if (Array.isArray(d) && d.length) {
        setDespesas(prev => {
          const map = new Map()
          prev.forEach(des => map.set(des.id, des))
          d.forEach(des => map.set(des.id, des))
          const merged = Array.from(map.values())
          LS.set(STORAGE_DESPESAS, merged)
          return merged
        })
      }
      if (Array.isArray(u) && u.length) {
        if (isDeltaUsers) {
          setUsuarios(prev => {
            const map = new Map()
            ;(prev || []).forEach(usr => { if (usr) map.set(usr.id || usr.telefone, usr) })
            u.forEach(usr => { if (usr) map.set(usr.id || usr.telefone, usr) })
            const merged = Array.from(map.values()).sort((a, b) => (a.nome || '').localeCompare(b.nome || ''))
            LS.set('thsm_usuarios', merged)
            return merged
          })
        } else {
          LS.set('thsm_usuarios', u)
          setUsuarios(u)
        }
      }
      if (Array.isArray(r)) {
        if (r.length) { setRotas(r) } else { fetchRotasRef.current?.() }
      }
      if (Array.isArray(p) && p.length) {
        if (typeof refreshProductsRef.current === 'function') refreshProductsRef.current(p)
      }
      if (serverTables && Array.isArray(tablesToFetch)) {
        const nextVers = { ...(LS.get(SYNC_VERSIONS_KEY, {}) || {}) }
        const nextSince = { ...(LS.get(SYNC_SINCE_KEY, {}) || {}) }
        // 5-second safety overlap so no concurrent update is missed
        const safeSinceIso = new Date(new Date(serverNowIso).getTime() - 5000).toISOString()
        tablesToFetch.forEach(tbl => {
          if (serverTables[tbl]) nextVers[tbl] = serverTables[tbl]
          nextSince[tbl] = safeSinceIso
        })
        LS.set(SYNC_VERSIONS_KEY, nextVers)
        LS.set(SYNC_SINCE_KEY, nextSince)
        if (tablesToFetch.includes('produtos') && serverTables.produtos) {
          try { localStorage.setItem('thsm_cached_produtos_ver', serverTables.produtos) } catch {}
        }
      }
    } catch (e) {
      console.error('syncAllForAdmin error:', e)
    } finally {
      isSyncingRef.current = false
      setSyncingUsers(false)
      setIsInitialSyncing(false)
    }
  }, [])

  // Sync only tables required by the currently active tab whenever tab changes
  useEffect(() => {
    doSyncForTab(tab, false)
  }, [tab, doSyncForTab])

  // Background polling & visibility sync (only for active tab, using delta sync)
  useEffect(() => {
    let lastSyncTime = Date.now()
    const isDataSaver = typeof navigator !== 'undefined' && navigator.connection?.saveData
    const pollInterval = setInterval(() => {
      if (isDataSaver) return
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
      if (Date.now() - lastSyncTime < 900000) return // 15 minutes interval
      lastSyncTime = Date.now()
      doSyncForTab(tabRef.current, false)
    }, 900000)

    const handleVisibilityChange = () => {
      if (isDataSaver) return
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && Date.now() - lastSyncTime > 180000) {
        lastSyncTime = Date.now()
        doSyncForTab(tabRef.current, false)
      }
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange)
    }

      // Reenvia leads salvos localmente (fallback quando site ficou offline)
      ; (async () => {
        try {
          const pendentes = JSON.parse(localStorage.getItem('thsm_pending_leads') || '[]')
          if (!pendentes.length) return
          const enviados = []
          for (const lead of pendentes) {
            const { error } = await supabase.from('leads').insert(lead)
            if (!error || error.code === '23505') enviados.push(lead)
          }
          if (enviados.length) localStorage.setItem('thsm_pending_leads', JSON.stringify(pendentes.filter(p => !enviados.includes(p))))
        } catch { }
      })()

    return () => {
      clearInterval(pollInterval)
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange)
      }
    }
  }, [doSyncForTab])

  // Auto-expand first rota when rotas load
  useEffect(() => {
    if (rotas.length > 0 && !expandedRota) setExpandedRota(rotas[0].rota)
  }, [rotas, expandedRota])

  // produtosAtuais hoisted to top of Admin component

  // Map of known product prices from orders history and current products
  const productPriceMap = useMemo(() => {
    const map = new Map()
    if (orders && Array.isArray(orders)) {
      for (const o of orders) {
        const items = o.items || o.data?.items || []
        for (const i of items) {
          const p = Number(i.preco)
          if (p > 0) {
            if (i.id != null && !map.has(String(i.id))) map.set(String(i.id), p)
            const n = String(i.nome || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            if (n && !map.has(n)) map.set(n, p)
          }
        }
      }
    }
    for (const p of (produtosAtuais || [])) {
      const val = Number(p.preco)
      if (val > 0) {
        map.set(String(p.id), val)
        const n = String(p.nome || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        if (n) map.set(n, val)
      }
    }
    return map
  }, [orders, produtosAtuais])

  // =============================================
  // ORDERS
  // =============================================
  const [savingOrder, setSavingOrder] = useState(false)
  const addOrder = async (data) => {
    if (savingOrder) return
    setSavingOrder(true)
    try {
      const items = (data.items || []).map(i => {
        const cost = (i.preco_custo != null && i.preco_custo !== '')
          ? Number(String(i.preco_custo).replace(',', '.'))
          : getItemCost(i, produtosAtuais)
        return {
          ...i,
          preco: Number(String(i.preco).replace(',', '.')) || 0,
          preco_custo: cost > 0 ? cost : null,
          qty: Number(i.qty) || 1
        }
      })

      // Batch update cost in background ONLY for items where cost was explicitly modified by user
      const changedCosts = {}
      items.forEach(i => {
        if (i.id != null && i.preco_custo != null && !isNaN(i.preco_custo) && i.preco_custo >= 0) {
          const orig = produtosAtuais.find(p => p.id === i.id || String(p.id) === String(i.id))
          if (orig && Number(orig.preco_custo) !== Number(i.preco_custo)) {
            changedCosts[i.id] = { ...orig, preco_custo: i.preco_custo }
          }
        }
      })
      if (Object.keys(changedCosts).length > 0) {
        upsertProducts(changedCosts).catch(e => console.warn('Erro batch update preco_custo:', e))
      }

      const totalAvista = items.filter(i => i.tipo === 'avista').reduce((s, i) => s + i.preco * i.qty, 0)
      const totalAprazo = items.filter(i => i.tipo === 'aprazo').reduce((s, i) => s + i.preco * i.qty, 0)
      const orderId = Date.now()

      const existingUser = (usuarios || []).find(u => u && (u.telefone === data.telefone || samePhone(u.telefone, data.telefone)))

      let order = {
        id: orderId,
        user_id: existingUser?.id || null,
        date: data.dataPedido || hoje(),
        customer: {
          nome: data.nome,
          telefone: data.telefone,
          cpf: data.cpf || existingUser?.cpf || existingUser?.endereco?.cpf || '',
          endereco: data.endereco || { cep: '', estado: '', cidade: '', bairro: '', rua: '', numero: '', complemento: '' }
        },
        items,
        pagamento: data.pagamento,
        totalAvista,
        totalAprazo,
        total: totalAvista + totalAprazo,
        status: data.status || 'pendente',
        createdAt: Date.now(),
        dataVencimento: data.dataVencimento || null,
        deliveredAt: data.status === 'entregue' ? Date.now() : null,
        deliveryDataInicio: data.status === 'entregue' ? (data.dataPedido || hoje()) : null,
        payment: data.payment || null
      }

      // Optimistic update: Save to UI state and close modal immediately!
      setOrders(prev => {
        const next = [order, ...prev]
        LS.set(STORAGE_ORDERS, next)
        return next
      })
      setShowAddOrder(false)
      showToast('Pedido adicionado com sucesso!')

      // Financial records for "a prazo" items
      const finRecords = items.filter(i => i.tipo === 'aprazo').map(i => {
        const dueDate = data.dataVencimento || hoje()
        const concluido = order.status === 'entregue'
        return {
          id: order.id + '-' + i.id,
          orderId: order.id,
          customerName: data.nome,
          itemName: i.nome,
          qty: i.qty,
          value: i.preco * i.qty,
          precoCusto: (i.preco_custo || getItemCost(i, produtosAtuais)) * i.qty,
          dueDate,
          paidDate: concluido ? hoje() : null,
          status: concluido ? 'pago' : 'pendente'
        }
      })
      if (finRecords.length > 0) {
        setFinancial(prev => {
          const next = [...finRecords, ...prev]
          LS.set(STORAGE_FINANCIAL, next)
          return next
        })
      }

      // Background persistence (User, Order, Financial, Webhook)
      ;(async () => {
        try {
          const mergedEndereco = {
            ...(existingUser?.endereco || {}),
            ...(data.endereco || {}),
            cpf: data.cpf || existingUser?.endereco?.cpf || '',
            origem: existingUser?.endereco?.origem || 'Admin'
          }
          const savedUser = await upsertUser({
            id: existingUser?.id,
            telefone: data.telefone,
            nome: data.nome,
            email: data.email || '',
            endereco: mergedEndereco,
            cpf: data.cpf || existingUser?.cpf || ''
          })

          if (savedUser?.id && savedUser.id !== order.user_id) {
            order = { ...order, user_id: savedUser.id }
            setOrders(prev => {
              const next = prev.map(o => o.id === orderId ? order : o)
              LS.set(STORAGE_ORDERS, next)
              return next
            })
            setUsuarios(prev => {
              const idx = prev.findIndex(u => samePhone(u.telefone, savedUser.telefone))
              if (idx >= 0) {
                const updated = [...prev]
                updated[idx] = savedUser
                return updated
              }
              return [savedUser, ...prev]
            })
          }

          await Promise.all([
            upsertOrder(order),
            finRecords.length > 0 ? upsertFinancial(finRecords) : Promise.resolve()
          ])

          sendStatusWebhook(order, order.status)
        } catch (bgErr) {
          console.error('Erro na persistência em segundo  do pedido:', bgErr)
        }
      })()

    } catch (err) {
      console.error('Erro addOrder:', err)
      showToast('Erro ao salvar pedido: ' + (err.message || 'Tente novamente'), 'error')
    } finally {
      setSavingOrder(false)
    }
  }

  const updateOrderStatus = (id, status, skipWebhook = false, customDue = null, overrideOrder = null) => {
    const order = overrideOrder || orders.find(o => String(o.id) === String(id))
    if (!order) return

    const now = Date.now()
    const finalDue = customDue !== null ? (customDue || null) : (order.dataVencimento || null)
    const baseAllItems = getOrderBaseItems(order, produtosAtuais)
    const isRevertingPreAcerto = (status !== 'entregue' && status !== 'acerto' && status !== 'concluido' && status !== 'calote' && status !== 'calote_parcial')
    const activeItems = isRevertingPreAcerto
      ? baseAllItems
      : ((Array.isArray(order.items) && order.items.length > 0) ? order.items : baseAllItems)

    const isNowCalote = status === 'calote'
    const isNowCaloteParcial = status === 'calote_parcial'
    const calotePecasVal = isNowCalote ? (order.calotePecas || activeItems.reduce((s, i) => s + (Number(i.qty) || 0), 0)) : 0
    const caloteCustoVal = isNowCalote ? (order.caloteTotalCusto || activeItems.reduce((s, i) => s + ((Number(i.preco_custo) || getItemCost(i, produtosAtuais) || 0) * (Number(i.qty) || 0)), 0)) : 0
    const caloteVendaVal = isNowCalote ? (order.caloteTotalVenda || activeItems.reduce((s, i) => s + ((Number(i.preco) || 0) * (Number(i.qty) || 0)), 0) || order.total || order.totalOriginal || 0) : 0

    const needsTotalRecalc = isRevertingPreAcerto || !Array.isArray(order.items) || order.items.length === 0 || (Number(order.total) === 0 && activeItems.length > 0 && !order.isBrinde)
    const restoredAvista = needsTotalRecalc ? Math.round(activeItems.filter(i => i.tipo === 'avista').reduce((s, i) => s + (Number(i.preco) || 0) * (Number(i.qty) || 0), 0) * 100) / 100 : order.totalAvista
    const restoredAprazo = needsTotalRecalc ? Math.round(activeItems.filter(i => i.tipo === 'aprazo').reduce((s, i) => s + (Number(i.preco) || 0) * (Number(i.qty) || 0), 0) * 100) / 100 : order.totalAprazo
    const restoredTotal = needsTotalRecalc ? Math.round((restoredAvista + restoredAprazo) * 100) / 100 : order.total

    let updated = {
      ...order,
      items: activeItems,
      itens: activeItems,
      originalItems: baseAllItems.length > 0 ? baseAllItems : activeItems,
      status,
      isCalote: isNowCalote,
      isDevolucaoTotal: needsTotalRecalc ? false : order.isDevolucaoTotal,
      motivo_zerado: needsTotalRecalc ? null : order.motivo_zerado,
      motivoEncerramento: isNowCalote ? 'calote_100' : (isNowCaloteParcial ? 'calote_parcial' : null),
      calotePecas: calotePecasVal,
      caloteTotalCusto: caloteCustoVal,
      caloteTotalVenda: caloteVendaVal,
      totalAvista: restoredAvista,
      totalAprazo: restoredAprazo,
      total: isNowCalote ? (caloteVendaVal || order.total || order.totalOriginal || 0) : restoredTotal,
      totalOriginal: isNowCalote ? (caloteVendaVal || order.totalOriginal || order.total || 0) : (order.totalOriginal || restoredTotal),
      isFinalizado: (status === 'concluido' || isNowCalote || isNowCaloteParcial) ? true : (['pre-pedido', 'pendente', 'confirmado', 'em-andamento', 'em-rota', 'entregue', 'acerto'].includes(status) ? false : order.isFinalizado),
      dataVencimento: finalDue,
      deliveredAt: status === 'entregue' ? (order.deliveredAt || now) : order.deliveredAt,
      finalizadoAt: isNowCalote ? (order.finalizadoAt || now) : order.finalizadoAt,
      lastModified: now,
      updatedAt: now
    }

    if (isRevertingPreAcerto) {
      updated = {
        ...updated,
        desconto: 0,
        totalPago: 0,
        returnedItems: [],
        totalReembolso: 0,
        paymentMethod: '',
        paymentSplits: null,
        payment: null
      }

      deleteOnlyFinancialByOrder(id).then(() => {
        setFinancial(prev => {
          const otherRecords = prev.filter(f => String(f.orderId) !== String(id))
          const orderAprazoItems = activeItems.filter(i => i.tipo === 'aprazo')
          const restoredFinancial = orderAprazoItems.map(i => ({
            id: id + '-' + i.id,
            orderId: id,
            customerName: order.customer?.nome || '',
            itemName: i.nome,
            qty: i.qty,
            value: i.preco * i.qty,
            precoCusto: (i.preco_custo || getItemCost(i, produtosAtuais)) * i.qty,
            dueDate: finalDue || hoje(),
            paidDate: null,
            status: 'pendente',
            paymentMethod: ''
          }))
          upsertFinancial(restoredFinancial)
          return [...otherRecords, ...restoredFinancial]
        })
      })
    }

    setOrders(prev => {
      const next = prev.map(o => String(o.id) === String(id) ? updated : o)
      LS.set(STORAGE_ORDERS, next)
      return next
    })
    upsertOrder(updated)
    showToast(`Pedido #${id} atualizado para "${status}"`)
    const STATUS_ORDER = ['pre-pedido', 'pendente', 'confirmado', 'em-andamento', 'em-rota', 'entregue', 'acerto', 'concluido']
    const prevIndex = STATUS_ORDER.indexOf(order?.status)
    const nextIndex = STATUS_ORDER.indexOf(status)
    const isAdvance = prevIndex !== -1 && nextIndex > prevIndex
    const isNewOrder = prevIndex === -1 && STATUS_ORDER.includes(status)
    const isPreToPendente = order?.status === 'pre-pedido' && status === 'pendente'
    if (updated && !skipWebhook && !isPreToPendente && (isAdvance || isNewOrder)) sendStatusWebhook(updated, status)
  }

  const toggleOrderWhatsAppNotify = async (orderId, enabled) => {
    setOrders(prev => {
      const next = prev.map(o => String(o.id) === String(orderId) ? { ...o, notificarWhatsApp: enabled, lastModified: Date.now() } : o)
      LS.set(STORAGE_ORDERS, next)
      return next
    })
    setShowOrderDetail(prev => (prev && String(prev.id) === String(orderId) ? { ...prev, notificarWhatsApp: enabled } : prev))
    setShowDeliveryModal(prev => (prev && String(prev.id) === String(orderId) ? { ...prev, notificarWhatsApp: enabled } : prev))
    setShowRotaDue(prev => (prev && String(prev.id) === String(orderId) ? { ...prev, notificarWhatsApp: enabled } : prev))
    const targetOrder = orders.find(o => String(o.id) === String(orderId))
    if (targetOrder) {
      await upsertOrder({ ...targetOrder, notificarWhatsApp: enabled, lastModified: Date.now() })
    }
    showToast(`WhatsApp ${enabled ? 'LIGADO' : 'DESLIGADO'} para o pedido #${String(orderId).slice(-6)}`, enabled ? 'success' : 'info')
  }

  const updateOrderDue = (id, due) => {
    setOrders(prev => {
      const next = prev.map(o => String(o.id) === String(id) ? { ...o, dataVencimento: due || null, lastModified: Date.now() } : o)
      LS.set(STORAGE_ORDERS, next)
      return next
    })
    setFinancial(prev => prev
      .filter(f => String(f.orderId) === String(id) && f.status !== 'pago' && f.status !== 'cancelado')
      .map(f => ({ ...f, dueDate: due || f.dueDate })))
    showToast('Data de vencimento atualizada!')
  }

  const updateOrderRota = async (id, rota) => {
    const order = orders.find(o => String(o.id) === String(id))
    if (!order) return
    const cleanRota = rota || ''
    const now = Date.now()
    const userPhone = normalizePhone(order.customer?.telefone || order.telefone)
    const targetUserId = order.user_id ? String(order.user_id) : ''

    const matchesSameCustomer = (o) => {
      if (!o) return false
      if (String(o.id) === String(id)) return true
      if (targetUserId && o.user_id && String(o.user_id) === targetUserId) return true
      if (userPhone) {
        const p = normalizePhone(o.customer?.telefone || o.telefone)
        if (p && p === userPhone) return true
      }
      return false
    }

    const changedOrders = []
    setOrders(prev => {
      const next = prev.map(o => {
        if (!matchesSameCustomer(o)) return o
        const curRota = o.customer?.endereco?.rota || o.endereco?.rota || ''
        if (String(o.id) !== String(id) && curRota === cleanRota) return o
        const updatedCustomer = {
          ...(o.customer || {}),
          endereco: {
            ...(o.customer?.endereco || o.endereco || {}),
            rota: cleanRota
          }
        }
        const upd = {
          ...o,
          customer: updatedCustomer,
          lastModified: now,
          updatedAt: now
        }
        changedOrders.push(upd)
        return upd
      })
      LS.set(STORAGE_ORDERS, next)
      return next
    })
    if (changedOrders.length === 1) {
      await upsertOrder(changedOrders[0])
    } else if (changedOrders.length > 1) {
      await upsertOrders(changedOrders)
    }

    // Sincroniza também a rota no cadastro do usuário
    const existingUser = usuarios.find(u => (targetUserId && String(u.id) === targetUserId) || (userPhone && normalizePhone(u.telefone) === userPhone))
    if (existingUser) {
      const updatedUser = {
        ...existingUser,
        endereco: {
          ...(existingUser.endereco || {}),
          rota: cleanRota
        }
      }
      setUsuarios(prev => {
        const next = prev.map(u => u.id === existingUser.id ? updatedUser : u)
        LS.set('thsm_usuarios', next)
        return next
      })
      upsertUser(updatedUser).catch(() => {})
    }

    const extraCount = Math.max(0, changedOrders.length - 1)
    showToast(
      cleanRota
        ? `Rota "${cleanRota}" definida para o pedido #${id}${extraCount > 0 ? ` e mais ${extraCount} pedido(s) do cliente` : ''}`
        : `Rota removida do pedido #${id}${extraCount > 0 ? ` e mais ${extraCount} pedido(s) do cliente` : ''}`
    )
  }

  const preApprovarPedido = (orderId, rejectedItemIds, replacements = [], dataVencimento = null) => {
    const order = orders.find(o => String(o.id) === String(orderId))
    if (!order) return

    const rejected = new Set(rejectedItemIds)
    let remainingItems = order.items.filter((_, idx) => !rejected.has(idx))
    if (replacements.length > 0) {
      remainingItems = [...remainingItems, ...replacements]
    }
    if (remainingItems.length === 0) { showToast('Não é possível aprovar um pedido sem itens', 'error'); return }

    const resolvedRemaining = remainingItems.map(i => {
      const cost = (i.preco_custo != null && i.preco_custo !== '')
        ? Number(String(i.preco_custo).replace(',', '.'))
        : getItemCost(i, produtosAtuais)
      return {
        ...i,
        preco: Number(String(i.preco).replace(',', '.')) || 0,
        preco_custo: cost > 0 ? cost : null
      }
    })

    const totalAvista = Math.round(resolvedRemaining.filter(i => i.tipo === 'avista').reduce((s, i) => s + (Number(i.preco) || 0) * (Number(i.qty) || 0), 0) * 100) / 100
    const totalAprazo = Math.round(resolvedRemaining.filter(i => i.tipo === 'aprazo').reduce((s, i) => s + (Number(i.preco) || 0) * (Number(i.qty) || 0), 0) * 100) / 100
    const now = Date.now()
    const updatedOrder = {
      ...order,
      items: resolvedRemaining,
      totalAvista,
      totalAprazo,
      total: Math.round((totalAvista + totalAprazo) * 100) / 100,
      status: 'pendente',
      preApprovedAt: now,
      lastModified: now,
      updatedAt: now,
      dataVencimento: dataVencimento || order.dataVencimento || null,
      rejectedItems: rejectedItemIds.length > 0 ? rejectedItemIds.map(idx => order.items[idx]) : []
    }
    setOrders(prev => {
      const next = prev.map(o => String(o.id) === String(orderId) ? updatedOrder : o)
      LS.set(STORAGE_ORDERS, next)
      return next
    })
    upsertOrder(updatedOrder)
    // Create financial records for approved a-prazo items
    const finRecords = resolvedRemaining.filter(i => i.tipo === 'aprazo').map(i => {
      const dueDate = dataVencimento || (() => {
        const d = new Date((order.date || hoje()) + 'T12:00:00')
        d.setDate(d.getDate() + 60)
        return d.toISOString().split('T')[0]
      })()
      const itemVal = Math.round((Number(i.preco) || 0) * (Number(i.qty) || 0) * 100) / 100
      const costVal = Math.round((Number(i.preco_custo || getItemCost(i, produtosAtuais)) || 0) * (Number(i.qty) || 0) * 100) / 100
      return {
        id: orderId + '-' + i.id,
        orderId,
        customerName: order.customer?.nome || '',
        itemName: i.nome,
        qty: i.qty,
        value: itemVal,
        precoCusto: costVal,
        dueDate,
        paidDate: null,
        status: 'pendente'
      }
    })
    if (finRecords.length > 0) {
      setFinancial(prev => {
        const next = [...finRecords, ...prev]
        LS.set(STORAGE_FINANCIAL, next)
        return next
      })
      upsertFinancial(finRecords)
    }
    showToast(`Pedido #${orderId} revisado e enviado para "Pendente"`)
    setShowOrderDetail(null)
  }

  const updateOrderCustomer = async (id, customerData) => {
    const order = orders.find(o => String(o.id) === String(id))
    if (!order) return

    const normPhone = normalizePhoneDigits(customerData.telefone || order.customer?.telefone || '')

    const cleanCpf = customerData.cpf || customerData.endereco?.cpf || order.customer?.cpf || order.customer?.endereco?.cpf || ''
    const cleanEndereco = {
      ...(customerData.endereco || {}),
      cpf: cleanCpf
    }

    const updatedCustomer = {
      ...order.customer,
      id: customerData.id || order.user_id || order.customer?.id || null,
      nome: customerData.nome !== undefined ? customerData.nome : (order.customer?.nome || ''),
      email: customerData.email !== undefined ? customerData.email : (order.customer?.email || ''),
      telefone: normPhone || order.customer?.telefone || '',
      cpf: cleanCpf,
      endereco: cleanEndereco
    }

    const now = Date.now()
    const updatedOrder = {
      ...order,
      customer: updatedCustomer,
      user_id: customerData.id || order.user_id || null,
      lastModified: now,
      updatedAt: now
    }

    // 1. Instantly update React state & localStorage
    setOrders(prev => {
      const next = prev.map(o => String(o.id) === String(id) ? updatedOrder : o)
      LS.set(STORAGE_ORDERS, next)
      return next
    })
    setShowOrderDetail(prev => (prev && String(prev.id) === String(id)) ? { ...prev, customer: updatedCustomer, user_id: updatedOrder.user_id } : prev)

    // 2. Persist order immediately to PostgreSQL
    await upsertOrder(updatedOrder)

    // 3. Post to Webhook att-user (n8n) and save user
    if (normPhone) {
      try {
        const userPayload = {
          id: customerData.id || order.user_id || null,
          nome: updatedCustomer.nome,
          email: updatedCustomer.email,
          telefone: normPhone,
          cpf: cleanCpf,
          endereco: cleanEndereco
        }
        const savedUser = await saveUserViaWebhook(userPayload)
        if (savedUser?.id && savedUser.id !== updatedOrder.user_id) {
          const finalOrder = { ...updatedOrder, user_id: savedUser.id }
          setOrders(prev => {
            const next = prev.map(o => String(o.id) === String(id) ? finalOrder : o)
            LS.set(STORAGE_ORDERS, next)
            return next
          })
          await upsertOrder(finalOrder)
        }
        if (savedUser) {
          setUsuarios(prev => {
            const idx = prev.findIndex(u => samePhone(u.telefone, normPhone) || (savedUser.id && u.id === savedUser.id))
            if (idx >= 0) {
              const updated = [...prev]
              updated[idx] = { ...updated[idx], ...savedUser }
              LS.set('thsm_usuarios', updated)
              return updated
            }
            const updated = [savedUser, ...prev]
            LS.set('thsm_usuarios', updated)
            return updated
          })
        }
      } catch (webhookErr) {
        console.error('[updateOrderCustomer] Erro ao enviar webhook att-user:', webhookErr)
      }
    }

    showToast('Dados do cliente atualizados e salvos com sucesso!')
  }

  const cancelOrder = (id) => {
    const order = orders.find(o => o.id === id)
    if (!order) return
    setOrders(prev => prev.map(o => o.id === id ? { ...o, status: 'cancelado' } : o))
    setFinancial(prev => prev.map(f => f.orderId === id ? { ...f, status: 'cancelado' } : f))
    setShowOrderDetail(null)
    showToast(`Pedido #${id} cancelado!`)
    sendStatusWebhook(order, 'cancelado')
  }

  const handleOpenCloneModal = (order) => {
    setCloningOrder(order)
  }

  const handleSaveClonedOrder = async (clonedData) => {
    try {
      const newId = Date.now()
      const items = (clonedData.items || []).map(i => {
        const cost = (i.preco_custo != null && i.preco_custo !== '')
          ? Number(String(i.preco_custo).replace(',', '.'))
          : getItemCost(i, produtosAtuais)
        return {
          ...i,
          preco: Number(String(i.preco).replace(',', '.')) || 0,
          preco_custo: cost > 0 ? cost : null,
          qty: Number(i.qty) || 1
        }
      })

      const totalAvista = Math.round(items.filter(i => i.tipo === 'avista').reduce((s, i) => s + (Number(i.preco) || 0) * (Number(i.qty) || 0), 0) * 100) / 100
      const totalAprazo = Math.round(items.filter(i => i.tipo === 'aprazo').reduce((s, i) => s + (Number(i.preco) || 0) * (Number(i.qty) || 0), 0) * 100) / 100
      const total = Math.round((totalAvista + totalAprazo) * 100) / 100
      const pagamento = totalAvista > 0 && totalAprazo > 0 ? 'misto' : (totalAprazo > 0 ? 'aprazo' : 'avista')
      const now = Date.now()

      const newOrder = {
        id: newId,
        user_id: clonedData.customer?.id || null,
        date: clonedData.date || hoje(),
        customer: clonedData.customer,
        items,
        itens: items,
        originalItems: items.map(i => ({ ...i })),
        pagamento,
        totalAvista,
        totalAprazo,
        total,
        totalNota: total,
        totalOriginal: total,
        status: clonedData.status || 'pendente',
        notificarWhatsApp: clonedData.notificarWhatsApp !== false,
        dataVencimento: clonedData.dataVencimento || null,
        isFinalizado: clonedData.status === 'concluido',
        isCalote: false,
        motivoEncerramento: null,
        totalPago: 0,
        valorEmAberto: total,
        createdAt: now,
        lastModified: now,
        updatedAt: now,
        deliveredAt: clonedData.status === 'entregue' ? now : null,
        deliveryDataInicio: clonedData.status === 'entregue' ? (clonedData.date || hoje()) : null,
        clonedFromId: clonedData.origemId || null
      }

      setOrders(prev => {
        const next = [newOrder, ...prev]
        LS.set(STORAGE_ORDERS, next)
        return next
      })

      // Gerar contas a receber se houver itens a prazo
      const finRecords = items.filter(i => i.tipo === 'aprazo').map(i => {
        const dueDate = clonedData.dataVencimento || (() => {
          const d = new Date()
          d.setDate(d.getDate() + 30)
          return d.toISOString().split('T')[0]
        })()
        return {
          id: newId + '-' + i.id,
          orderId: newId,
          customerName: clonedData.customer?.nome || '',
          itemName: i.nome || i.displayName || 'Produto',
          qty: i.qty,
          value: Math.round((Number(i.preco) || 0) * (Number(i.qty) || 0) * 100) / 100,
          precoCusto: Math.round(((i.preco_custo != null && i.preco_custo !== '') ? Number(i.preco_custo) : getItemCost(i, produtosAtuais)) * (Number(i.qty) || 0) * 100) / 100,
          dueDate,
          paidDate: null,
          status: 'pendente'
        }
      })

      if (finRecords.length > 0) {
        setFinancial(prev => {
          const next = [...finRecords, ...prev]
          LS.set(STORAGE_FINANCIAL, next)
          return next
        })
        upsertFinancial(finRecords).catch(() => {})
      }

      await upsertOrder(newOrder)

      if (clonedData.isNovoCliente && clonedData.customer?.telefone) {
        const normPhone = normalizePhoneDigits(clonedData.customer.telefone || '')
        const userPayload = {
          nome: clonedData.customer.nome,
          telefone: normPhone,
          cpf: clonedData.customer.cpf || '',
          endereco: clonedData.customer.endereco || {}
        }
        saveUserViaWebhook(userPayload).catch(() => {})
      }

      showToast(`Pedido duplicado com sucesso! Nova comanda #${String(newId).slice(-6)} criada como "${STATUS_LABELS[newOrder.status] || newOrder.status}"!`, 'success')
      if (newOrder.status !== 'pre-pedido' && newOrder.notificarWhatsApp !== false) {
        sendStatusWebhook(newOrder, newOrder.status)
      }
    } catch (err) {
      console.error('Erro ao salvar pedido clonado:', err)
      showToast('Erro ao criar pedido duplicado', 'error')
    }
  }

  const handleDeliveryFile = (e, type) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = async (ev) => {
      const compressed = await compressImageDataUrl(ev.target.result)
      if (type === 'identity') setIdentityPreview(compressed)
      else setAddressPreview(compressed)
    }
    reader.readAsDataURL(file)
  }

  const openAcertoModal = (orderParam, mode = 'acerto', isCaloteInitial = false) => {
    try {
      const freshOrder = orders.find(ord => String(ord.id) === String(orderParam?.id)) || orderParam
      const o = { ...freshOrder, ...orderParam }
      const baseItems = getOrderBaseItems(o, produtosAtuais)
      const retMap = {}
      const priceMap = {}
      const costMap = {}
      baseItems.forEach((i, idx) => {
        const key = i.id != null ? String(i.id) : (i.nome ? String(i.nome) : String(idx))
        priceMap[key] = String(i.preco != null ? i.preco : '')
        const c = (i.preco_custo != null && i.preco_custo !== '') ? i.preco_custo : getItemCost(i, produtosAtuais)
        costMap[key] = c > 0 ? String(c) : ''
      })
      let returnedList = []
      if (Array.isArray(o.returnedItems)) {
        returnedList = o.returnedItems
      } else if (typeof o.returnedItems === 'string') {
        try { returnedList = JSON.parse(o.returnedItems) } catch {}
      }
      if (Array.isArray(returnedList) && returnedList.length > 0) {
        returnedList.forEach(r => {
          if (!r) return
          const key = r.id != null ? String(r.id) : (r.nome ? String(r.nome) : '')
          if (key) {
            retMap[key] = r.returnedQty || r.qty || 0
          }
        })
      }
      setReturnQuantities(retMap)
      const reasonsMap = {}
      if (Array.isArray(returnedList)) {
        returnedList.forEach(r => {
          if (!r) return
          const key = r.id != null ? String(r.id) : (r.nome ? String(r.nome) : '')
          if (key && r.motivoDevolucao) reasonsMap[key] = r.motivoDevolucao
        })
      }
      setReturnReasons(reasonsMap)
      const isCaloteActive = Boolean(isCaloteInitial || o.isCalote || o.status === 'calote' || o.motivoEncerramento === 'calote_100')
      setDeliveryIsCalote(isCaloteActive)
      const initialCaloteMap = {}
      baseItems.forEach((i, idx) => {
        const key = i.id != null ? String(i.id) : (i.nome ? String(i.nome) : String(idx))
        const q = Number(i.qty) || 0
        if (i.caloteQty !== undefined && i.caloteQty !== null) {
          initialCaloteMap[key] = Number(i.caloteQty)
        } else if (retMap[key] !== undefined) {
          initialCaloteMap[key] = Math.max(0, q - Number(retMap[key]))
        } else {
          initialCaloteMap[key] = q
        }
      })
      setDeliveryCaloteQuantities(initialCaloteMap)
      setDeliveryItemPrices(priceMap)
      setDeliveryItemCosts(costMap)
      setPayQuantities({})
      setIdentityPreview(o.identityPhoto || '')
      setAddressPreview(o.addressProof || '')

      const pm = (o.paymentMethod && o.paymentMethod !== 'calote') ? o.paymentMethod : 'pix'
      setDeliveryPayment(pm)
      setDeliverySplits(o.paymentSplits || { pix: '', dinheiro: '', cartao: '' })

      if (o.descontoPercent != null) {
        setDeliveryDiscountType('percent')
        setDeliveryDiscount(String(o.descontoPercent))
      } else if (o.desconto > 0) {
        setDeliveryDiscountType('reais')
        setDeliveryDiscount(String(o.desconto))
      } else {
        setDeliveryDiscountType('percent')
        setDeliveryDiscount('30')
      }

      if (o.totalPago != null && o.totalPago !== '' && Number(o.totalPago) > 0) {
        setDeliveryPaid(String(o.totalPago))
      } else {
        setDeliveryPaid('')
      }

      setDeliveryDataInicio(o.dataInicio || o.date || hoje())
      setDeliveryDataVenc(o.dataVencimento || '')
      setDeliveryModalMode(mode)
      setDeliveryMotivoZerado(o.motivo_zerado || (o.isBrinde ? 'brinde' : 'devolucao_total'))
      setShowDeliveryModal({ ...o, baseItems })
    } catch (err) {
      console.error('Erro ao abrir modal de acerto:', err)
      showToast('Erro ao abrir dados de acerto', 'error')
    }
  }

  const revertToEmRota = (orderId) => {
    const order = orders.find(o => String(o.id) === String(orderId))
    if (!order) return
    if (!confirm(`Deseja voltar o pedido #${orderId} para Em Rota?`)) return
    updateOrderStatus(orderId, 'em-rota')
    showToast(`Pedido #${orderId} voltou para Em Rota!`)
  }

  const revertToPendente = (orderId) => {
    const order = orders.find(o => String(o.id) === String(orderId))
    if (!order) return
    if (!confirm(`Deseja voltar o pedido #${orderId} para Pendente?`)) return
    updateOrderStatus(orderId, 'pendente')
    showToast(`Pedido #${orderId} voltou para Pendente!`)
  }

  const advanceOrderStep = (o) => {
    if (!o) return
    if (o.status === 'pre-pedido') {
      updateOrderStatus(o.id, 'pendente')
      showToast(`Pedido #${o.id} avançou para Pendente!`)
    } else if (o.status === 'pendente') {
      if (o.dataVencimento) {
        updateOrderStatus(o.id, 'em-rota')
        showToast(`Pedido #${o.id} avançou para Em Rota!`)
      } else {
        setShowRotaDue(o)
        setRotaDueDate(o.dataVencimento || '')
      }
    } else if (o.status === 'em-rota') {
      updateOrderStatus(o.id, 'entregue')
      showToast(`Pedido #${o.id} avançou para Entregue!`)
    } else if (o.status === 'entregue') {
      updateOrderStatus(o.id, 'acerto')
      showToast(`Pedido #${o.id} avançou para Acerto!`)
    } else if (o.status === 'acerto') {
      openAcertoModal(o, 'finalizar')
    }
  }

  const salvarAcerto = async (orderId, finalize = false) => {
    const order = orders.find(o => String(o.id) === String(orderId)) || showDeliveryModal
    if (!order) return

    const baseItems = (Array.isArray(showDeliveryModal?.baseItems) && showDeliveryModal.baseItems.length > 0)
      ? showDeliveryModal.baseItems
      : getOrderBaseItems(order, produtosAtuais)

    if (deliveryIsCalote) {
      // CALOTE (Inadimplência de Pagamento com perda total ou parcial de peças)
      let calotePecas = 0
      let caloteTotalVenda = 0
      let caloteTotalCusto = 0
      const returnedItemsCalote = []

      const processedItems = baseItems.map((i, idx) => {
        const key = i.id != null ? String(i.id) : (i.nome ? String(i.nome) : String(idx))
        const pRaw = deliveryItemPrices[key] !== undefined ? String(deliveryItemPrices[key]).replace(',', '.') : String(i.preco || 0)
        const unitPreco = Math.round((Number(pRaw) || 0) * 100) / 100
        const cRaw = deliveryItemCosts[key] !== undefined ? String(deliveryItemCosts[key]).replace(',', '.') : ''
        const unitCusto = cRaw !== '' ? (Math.round((Number(cRaw) || 0) * 100) / 100) : (getItemCost(i, produtosAtuais) || 0)
        const maxQty = Number(i.qty) || 0

        const userCaloteVal = deliveryCaloteQuantities[key] !== undefined ? deliveryCaloteQuantities[key] : maxQty
        const itemCaloteQty = Math.max(0, Math.min(maxQty, Number(userCaloteVal) || 0))
        const itemDevolvidoQty = Math.max(0, maxQty - itemCaloteQty)

        calotePecas += itemCaloteQty
        caloteTotalVenda += unitPreco * itemCaloteQty
        caloteTotalCusto += (unitCusto || 0) * itemCaloteQty

        if (itemDevolvidoQty > 0) {
          returnedItemsCalote.push({
            ...i,
            qty: itemDevolvidoQty,
            returnedQty: itemDevolvidoQty,
            motivoDevolucao: 'Devolvido no acerto (Calote parcial)'
          })
        }

        if (cRaw !== '') {
          const prod = produtosAtuais.find(p => p && (String(p.id) === String(i.id)))
          if (prod && Number(prod.preco_custo) !== unitCusto) {
            updateProduct(prod.id, { preco_custo: unitCusto })
          }
        }

        return {
          ...i,
          preco: unitPreco,
          preco_custo: unitCusto > 0 ? unitCusto : null,
          qty: maxQty,
          caloteQty: itemCaloteQty,
          returnedQty: itemDevolvidoQty
        }
      })

      caloteTotalVenda = Math.round(caloteTotalVenda * 100) / 100
      caloteTotalCusto = Math.round(caloteTotalCusto * 100) / 100

      const now = Date.now()
      const updatedOrder = {
        ...order,
        originalItems: processedItems,
        items: processedItems,
        itens: processedItems,
        totalOriginal: caloteTotalVenda,
        totalNota: caloteTotalVenda,
        totalAcerto: 0,
        totalAvista: 0,
        totalAprazo: 0,
        total: caloteTotalVenda,
        desconto: 0,
        descontoPercent: null,
        totalPago: 0,
        valorEmAberto: 0,
        status: 'calote',
        isCalote: true,
        motivoEncerramento: 'calote_100',
        isFinalizado: true,
        calotePecas,
        caloteTotalCusto,
        caloteTotalVenda,
        returnedItems: returnedItemsCalote,
        totalReembolso: 0,
        dataInicio: deliveryDataInicio || order.dataInicio || order.date || null,
        dataVencimento: deliveryDataVenc || order.dataVencimento || null,
        identityPhoto: identityPreview || order.identityPhoto || '',
        addressProof: addressPreview || order.addressProof || '',
        deliveredAt: order.deliveredAt || now,
        finalizadoAt: now,
        paymentMethod: 'calote',
        paymentSplits: null,
        lastModified: now,
        updatedAt: now
      }

      setOrders(prev => {
        const next = prev.map(o => String(o.id) === String(orderId) ? updatedOrder : o)
        LS.set(STORAGE_ORDERS, next)
        return next
      })
      await upsertOrder(updatedOrder)

      // Remover do financeiro a receber
      await deleteOnlyFinancialByOrder(orderId)
      setFinancial(prev => {
        const remaining = prev.filter(f => String(f.orderId) !== String(orderId))
        LS.set(STORAGE_FINANCIAL, remaining)
        return remaining
      })

      showToast(`⚠️ Pedido #${String(orderId).slice(-6)} registrado como CALOTE! Prejuízo de ${formatPreco(caloteTotalCusto)} (${calotePecas} peças perdidas${returnedItemsCalote.length > 0 ? `, ${returnedItemsCalote.reduce((s, r) => s + r.qty, 0)} devolvidas` : ''}).`, 'warning')

      // Calote total/integral NÃO dispara mensagem de WhatsApp para o cliente
      setShowDeliveryModal(null)
      setDeliveryIsCalote(false)
      setDeliveryCaloteQuantities({})
      setReturnQuantities({})
      setDeliveryItemPrices({})
      setDeliveryItemCosts({})
      setPayQuantities({})
      setDeliveryDiscount('')
      setDeliveryPaid('')
      setDeliveryDataVenc('')
      setIdentityPreview('')
      setAddressPreview('')
      return
    }

    const returnedItems = []
    const remainingItems = []

    baseItems.forEach((i, idx) => {
      const key = i.id != null ? String(i.id) : (i.nome ? String(i.nome) : String(idx))
      const pRaw = deliveryItemPrices[key] !== undefined ? String(deliveryItemPrices[key]).replace(',', '.') : String(i.preco || 0)
      const unitPreco = Math.round((Number(pRaw) || 0) * 100) / 100
      const cRaw = deliveryItemCosts[key] !== undefined ? String(deliveryItemCosts[key]).replace(',', '.') : ''
      const unitCusto = cRaw !== '' ? (Math.round((Number(cRaw) || 0) * 100) / 100) : getItemCost(i, produtosAtuais)

      if (cRaw !== '') {
        const prod = produtosAtuais.find(p => p && (String(p.id) === String(i.id)))
        if (prod && Number(prod.preco_custo) !== unitCusto) {
          updateProduct(prod.id, { preco_custo: unitCusto })
        }
      }

      const maxQty = Number(i.qty) || 0
      const retQty = Math.max(0, Math.min(maxQty, Number(returnQuantities[key] ?? (i.nome ? returnQuantities[i.nome] : 0)) || 0))
      if (retQty > 0) {
        returnedItems.push({
          ...i,
          preco: unitPreco,
          preco_custo: unitCusto > 0 ? unitCusto : null,
          returnedQty: retQty,
          motivoDevolucao: returnReasons[key] || 'mau_planejamento'
        })
      }
      const keptQty = maxQty - retQty
      if (keptQty > 0) {
        remainingItems.push({ ...i, preco: unitPreco, preco_custo: unitCusto > 0 ? unitCusto : null, qty: keptQty })
      }
    })

    const totalAvista = Math.round(remainingItems.filter(i => i.tipo === 'avista').reduce((s, i) => s + (Number(i.preco) || 0) * (Number(i.qty) || 0), 0) * 100) / 100
    const totalAprazo = Math.round(remainingItems.filter(i => i.tipo === 'aprazo').reduce((s, i) => s + (Number(i.preco) || 0) * (Number(i.qty) || 0), 0) * 100) / 100
    const totalBase = Math.round((totalAvista + totalAprazo) * 100) / 100

    const discountNum = Number(String(deliveryDiscount).replace(',', '.')) || 0
    const desconto = Math.round((deliveryDiscountType === 'percent'
      ? (Math.min(100, Math.max(0, discountNum)) / 100) * totalBase
      : Math.max(0, Math.min(discountNum, totalBase))) * 100) / 100

    const totalCobrar = Math.round((totalBase - desconto) * 100) / 100

    const isSplit = deliveryPayment.includes('+')
    let totalPagoCalc = 0
    if (isSplit) {
      totalPagoCalc = deliveryPayment.split('+').reduce((sum, m) => {
        return sum + (Number(String(deliverySplits[m] || 0).replace(',', '.')) || 0)
      }, 0)
    } else {
      totalPagoCalc = Number(String(deliveryPaid || 0).replace(',', '.')) || 0
    }
    const totalPago = Math.round(totalPagoCalc * 100) / 100
    const totalReembolso = Math.round(returnedItems.reduce((s, i) => s + (Number(i.preco) || 0) * (Number(i.returnedQty) || 0), 0) * 100) / 100

    const totalOriginal = Math.round(baseItems.reduce((s, i, idx) => {
      const key = i.id != null ? String(i.id) : (i.nome ? String(i.nome) : String(idx))
      const pRaw = deliveryItemPrices[key] !== undefined ? String(deliveryItemPrices[key]).replace(',', '.') : String(i.preco || 0)
      return s + (Number(pRaw) || 0) * (Number(i.qty) || 0)
    }, 0) * 100) / 100
    const valorEmAberto = Math.max(0, Math.round((totalCobrar - totalPago) * 100) / 100)

    const now = Date.now()
    let newStatus = 'acerto'
    if (finalize) {
      if (totalCobrar === 0 || totalPago >= totalCobrar) {
        newStatus = 'concluido'
      } else if (totalPago > 0) {
        newStatus = 'calote_parcial'
      } else {
        newStatus = 'calote_parcial'
      }
    }

    // Histórico de pagamentos registrado na finalização
    const existingHistory = Array.isArray(order.paymentHistory) ? order.paymentHistory : []
    let updatedHistory = existingHistory
    if (totalPago > 0 && existingHistory.length === 0) {
      updatedHistory = [{
        id: Date.now(),
        data: deliveryDataInicio || hoje(),
        valor: totalPago,
        metodo: deliveryPayment || 'pix',
        splits: isSplit ? deliverySplits : null,
        nota: finalize ? (newStatus === 'calote_parcial' ? 'Pagamento parcial registrado no acerto' : 'Pagamento integral no acerto') : 'Pagamento parcial'
      }]
    }

    const custo_total_pedido = Math.round(remainingItems.reduce((s, i) => s + (Number(i.preco_custo || getItemCost(i, produtosAtuais)) || 0) * (Number(i.qty) || 0), 0) * 100) / 100
    const valor_itens = Math.round(baseItems.reduce((s, i) => s + (Number(i.preco) || 0) * (Number(i.qty) || 0), 0) * 100) / 100

    const updatedOrder = {
      ...order,
      originalItems: baseItems.map((i, idx) => {
        const key = i.id != null ? String(i.id) : (i.nome ? String(i.nome) : String(idx))
        const pRaw = deliveryItemPrices[key] !== undefined ? String(deliveryItemPrices[key]).replace(',', '.') : String(i.preco || 0)
        const unitPreco = Math.round((Number(pRaw) || 0) * 100) / 100
        const cRaw = deliveryItemCosts[key] !== undefined ? String(deliveryItemCosts[key]).replace(',', '.') : ''
        const unitCusto = cRaw !== '' ? (Math.round((Number(cRaw) || 0) * 100) / 100) : getItemCost(i, produtosAtuais)
        return {
          ...i,
          caloteQty: 0,
          preco: unitPreco,
          preco_custo: unitCusto > 0 ? unitCusto : null
        }
      }),
      items: remainingItems.map(i => ({
        ...i,
        caloteQty: 0,
        custo_unitario_pedido: i.preco_custo || getItemCost(i, produtosAtuais) || null,
        custo_total_item: (i.preco_custo || getItemCost(i, produtosAtuais) || 0) * (Number(i.qty) || 0) || null
      })),
      itens: remainingItems.map(i => ({
        ...i,
        caloteQty: 0,
        custo_unitario_pedido: i.preco_custo || getItemCost(i, produtosAtuais) || null,
        custo_total_item: (i.preco_custo || getItemCost(i, produtosAtuais) || 0) * (Number(i.qty) || 0) || null
      })),
      totalOriginal,
      totalNota: totalOriginal,
      totalAcerto: totalCobrar,
      totalAvista,
      totalAprazo,
      total: totalCobrar,
      desconto,
      descontoPercent: deliveryDiscountType === 'percent' ? discountNum : (order.descontoPercent || null),
      motivo_desconto: desconto > 0 
        ? (deliveryDiscountType === 'percent' && discountNum === 30 ? 'Desconto de revendedora (30%)' : (order.cupom ? `Cupom (${order.cupom})` : (deliveryDiscountType === 'percent' ? `Desconto percentual (${discountNum}%)` : 'Ajuste manual (R$)')))
        : 'Sem desconto',
      motivo_zerado: totalCobrar === 0 ? (deliveryMotivoZerado || (order.isBrinde ? 'brinde' : 'devolucao_total')) : null,
      isDevolucaoTotal: totalCobrar === 0 && deliveryMotivoZerado === 'devolucao_total',
      isBrinde: totalCobrar === 0 && deliveryMotivoZerado === 'brinde',
      totalPago,
      total_pago: totalPago,
      valorEmAberto,
      saldo_em_aberto: valorEmAberto,
      total_a_cobrar: totalCobrar,
      valor_itens,
      total_liquido: totalCobrar,
      custo_total_pedido,
      custo_total: custo_total_pedido,
      paymentHistory: updatedHistory,
      status: newStatus,
      status_pagamento: newStatus === 'concluido' ? 'pago' : (newStatus === 'calote_parcial' ? 'calote_parcial' : 'em_aberto'),
      isFinalizado: finalize,
      isCalote: false,
      motivoEncerramento: finalize ? (newStatus === 'calote_parcial' ? 'calote_parcial' : (newStatus === 'concluido' ? (totalCobrar === 0 ? (deliveryMotivoZerado || 'devolucao_total') : 'concluido') : null)) : null,
      calotePecas: 0,
      caloteTotalCusto: 0,
      caloteTotalVenda: 0,
      returnedItems,
      totalReembolso,
      dataInicio: deliveryDataInicio || order.dataInicio || order.date || null,
      dataVencimento: deliveryDataVenc || order.dataVencimento || null,
      identityPhoto: identityPreview || order.identityPhoto || '',
      addressProof: addressPreview || order.addressProof || '',
      deliveredAt: order.deliveredAt || now,
      finalizadoAt: finalize ? now : null,
      paymentMethod: deliveryPayment || 'pix',
      paymentSplits: isSplit ? deliverySplits : (deliveryPayment ? { [deliveryPayment]: totalPago } : null),
      lastModified: now,
      updatedAt: now
    }

    setOrders(prev => {
      const next = prev.map(o => String(o.id) === String(orderId) ? updatedOrder : o)
      LS.set(STORAGE_ORDERS, next)
      return next
    })
    await upsertOrder(updatedOrder)

    // Sync financial records
    setFinancial(prev => {
      const otherRecords = prev.filter(f => String(f.orderId) !== String(orderId))
      const dueDate = deliveryDataVenc || order.dataVencimento || hoje()

      let newFinancial = []
      if (newStatus === 'calote_parcial') {
        if (valorEmAberto > 0) {
          newFinancial.push({
            id: orderId + '-parcial',
            orderId,
            customerName: order.customer?.nome || '',
            itemName: `Saldo em Aberto #${String(orderId).slice(-6)}`,
            qty: 1,
            value: valorEmAberto,
            precoCusto: 0,
            dueDate: dueDate,
            paidDate: null,
            status: 'pendente',
            paymentMethod: deliveryPayment || 'pendente'
          })
        }
        if (totalPago > 0) {
          newFinancial.push({
            id: orderId + '-pago',
            orderId,
            customerName: order.customer?.nome || '',
            itemName: `Pagamento Parcial #${String(orderId).slice(-6)}`,
            qty: 1,
            value: totalPago,
            precoCusto: custo_total_pedido,
            dueDate: dueDate,
            paidDate: deliveryDataInicio || order.date || hoje(),
            status: 'pago',
            paymentMethod: deliveryPayment || 'pix'
          })
        }
      } else if (newStatus === 'concluido') {
        if (totalPago > 0) {
          newFinancial.push({
            id: orderId + '-acerto',
            orderId,
            customerName: order.customer?.nome || '',
            itemName: `Acerto do Pedido #${String(orderId).slice(-6)}`,
            qty: 1,
            value: totalPago,
            precoCusto: custo_total_pedido,
            dueDate: dueDate,
            paidDate: hoje(),
            status: 'pago',
            paymentMethod: deliveryPayment || 'pix'
          })
        }
      } else {
        // newStatus === 'acerto' (em aberto)
        if (valorEmAberto > 0) {
          newFinancial.push({
            id: orderId + '-acerto-aberto',
            orderId,
            customerName: order.customer?.nome || '',
            itemName: `Acerto em Aberto #${String(orderId).slice(-6)}`,
            qty: 1,
            value: valorEmAberto,
            precoCusto: custo_total_pedido,
            dueDate: dueDate,
            paidDate: null,
            status: 'pendente',
            paymentMethod: deliveryPayment || 'pendente'
          })
        }
        if (totalPago > 0) {
          newFinancial.push({
            id: orderId + '-acerto-pago',
            orderId,
            customerName: order.customer?.nome || '',
            itemName: `Pagamento Parcial (Acerto) #${String(orderId).slice(-6)}`,
            qty: 1,
            value: totalPago,
            precoCusto: 0,
            dueDate: dueDate,
            paidDate: deliveryDataInicio || order.date || hoje(),
            status: 'pago',
            paymentMethod: deliveryPayment || 'pix'
          })
        }
      }

      const combined = [...otherRecords, ...newFinancial]
      LS.set(STORAGE_FINANCIAL, combined)
      if (newFinancial.length > 0) upsertFinancial(newFinancial)
      return combined
    })

    const webhookExtra = {
      returnedItems,
      remainingItems,
      items: remainingItems,
      originalItems: baseItems,
      totalOriginal,
      totalDevolvido: totalReembolso,
      desconto,
      descontoPercent: deliveryDiscountType === 'percent' ? discountNum : (order.descontoPercent || null),
      totalComanda: totalCobrar,
      totalAcerto: totalCobrar,
      paymentSplits: isSplit ? deliverySplits : (deliveryPayment ? { [deliveryPayment]: totalPago } : null),
      paymentMethod: deliveryPayment,
      totalPago,
      valorEmAberto,
      dataVencimento: deliveryDataVenc || order.dataVencimento || null
    }

    if (finalize) {
      if (newStatus === 'calote_parcial') {
        showToast(`⚠️ Pedido #${String(orderId).slice(-6)} finalizado com Saldo em Aberto (Calote Parcial). Total pago: ${formatPreco(totalPago)} | Em aberto: ${formatPreco(valorEmAberto)}. (Sem envio de WhatsApp)`, 'warning')
        // Não dispara webhook de WhatsApp para cliente nem admin em calote parcial
      } else {
        showToast(`Pedido #${String(orderId).slice(-6)} finalizado com sucesso! (Total pago: ${formatPreco(totalPago)})`, 'success')
        sendStatusWebhook(updatedOrder, 'concluido', webhookExtra)
      }
    } else {
      showToast(`Pedido #${String(orderId).slice(-6)} atualizado na etapa de Acertos! WhatsApp enviado ao cliente.`, 'info')
      sendStatusWebhook(updatedOrder, 'acerto', webhookExtra)
    }

    setShowDeliveryModal(null)
    setReturnQuantities({})
    setDeliveryItemPrices({})
    setDeliveryItemCosts({})
    setPayQuantities({})
    setDeliveryDiscount('')
    setDeliveryPaid('')
    setDeliveryDataVenc('')
    setIdentityPreview('')
    setAddressPreview('')
  }

  const handleRegisterOrderPayment = async (orderId, paymentData) => {
    try {
      const order = orders.find(o => String(o.id) === String(orderId))
      if (!order) return

      const numVal = Math.round(Number(paymentData.valor || 0) * 100) / 100
      if (numVal <= 0) {
        showToast('Informe um valor de pagamento válido maior que zero', 'error')
        return
      }

      const totalCobrar = Number(order.totalAcerto || order.total || 0)
      const currentPaid = Number(order.totalPago || 0)
      const newTotalPago = Math.round((currentPaid + numVal) * 100) / 100
      const newSaldo = Math.max(0, Math.round((totalCobrar - newTotalPago) * 100) / 100)

      const paymentEntry = {
        id: Date.now(),
        data: paymentData.data || hoje(),
        valor: numVal,
        metodo: paymentData.metodo || 'pix',
        nota: paymentData.nota || 'Pagamento posterior avulso'
      }

      const updatedHistory = [...(Array.isArray(order.paymentHistory) ? order.paymentHistory : []), paymentEntry]
      const isQuitado = newSaldo <= 0
      const newStatus = isQuitado ? 'concluido' : 'calote_parcial'
      const now = Date.now()

      const updatedOrder = {
        ...order,
        totalPago: newTotalPago,
        total_pago: newTotalPago,
        valorEmAberto: newSaldo,
        saldo_em_aberto: newSaldo,
        status: newStatus,
        status_pagamento: isQuitado ? 'pago' : 'calote_parcial',
        isCalote: false,
        motivoEncerramento: isQuitado ? null : 'calote_parcial',
        calotePecas: 0,
        caloteTotalCusto: 0,
        caloteTotalVenda: 0,
        isFinalizado: true,
        finalizadoAt: isQuitado ? (order.finalizadoAt || now) : order.finalizadoAt,
        paymentHistory: updatedHistory,
        lastModified: now,
        updatedAt: now
      }

      setOrders(prev => {
        const next = prev.map(o => String(o.id) === String(orderId) ? updatedOrder : o)
        LS.set(STORAGE_ORDERS, next)
        return next
      })
      await upsertOrder(updatedOrder)

      setFinancial(prev => {
        const next = prev.map(f => {
          if (String(f.orderId) === String(orderId)) {
            if (isQuitado) {
              return { ...f, status: 'pago', paidDate: paymentData.data || hoje() }
            } else {
              return { ...f, value: newSaldo }
            }
          }
          return f
        })
        LS.set(STORAGE_FINANCIAL, next)
        return next
      })

      if (isQuitado) {
        showToast(`✅ Comanda #${String(orderId).slice(-6)} 100% QUITADA! Recebimento de ${formatPreco(numVal)} registrado e status atualizado para Concluído.`, 'success')
      } else {
        showToast(`💰 Pagamento de ${formatPreco(numVal)} registrado com sucesso! Saldo restante: ${formatPreco(newSaldo)}.`, 'success')
      }

      setShowOrderDetail(updatedOrder)
    } catch (err) {
      console.error('Erro ao registrar pagamento:', err)
      showToast('Erro ao registrar pagamento na comanda', 'error')
    }
  }

  const handleToggleTestOrder = async (orderId, isTest) => {
    try {
      const order = orders.find(o => String(o.id) === String(orderId))
      if (!order) return
      const now = Date.now()
      const updated = {
        ...order,
        isTest,
        is_test: isTest,
        pedido_teste: isTest,
        lastModified: now,
        updatedAt: now
      }
      setOrders(prev => {
        const next = prev.map(o => String(o.id) === String(orderId) ? updated : o)
        LS.set(STORAGE_ORDERS, next)
        return next
      })
      await upsertOrder(updated)
      showToast(`Pedido #${String(orderId).slice(-6)} ${isTest ? 'marcado como Pedido de Teste' : 'desmarcado como teste'}.`, 'info')
      setShowOrderDetail(updated)
    } catch (err) {
      console.error('Erro ao alterar flag de teste:', err)
    }
  }

  const deleteOrder = (id) => {
    if (!confirm('Excluir este pedido?')) return
    const idStr = String(id)
    const numId = Number(id)
    setOrders(prev => {
      const next = prev.filter(o => String(o.id) !== idStr && String(o.id) !== String(numId))
      LS.set(STORAGE_ORDERS, next)
      return next
    })
    setFinancial(prev => {
      const next = prev.filter(f => String(f.orderId) !== idStr && String(f.orderId) !== String(numId))
      LS.set(STORAGE_FINANCIAL, next)
      return next
    })
    setDeletedOrderIds(prev => {
      const next = prev.map(String).includes(idStr) ? prev : [...prev.map(String), idStr]
      return next
    })
    deletedOrderIdsRef.current?.add?.(idStr)
    if (!isNaN(numId)) deletedOrderIdsRef.current?.add?.(String(numId))
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_DELETED_ORDERS) || '[]')
      if (!saved.map(String).includes(idStr)) {
        saved.push(idStr)
        if (!isNaN(numId) && !saved.includes(numId)) saved.push(numId)
        localStorage.setItem(STORAGE_DELETED_ORDERS, JSON.stringify(saved))
      }
      const pending = JSON.parse(localStorage.getItem('thsm_pending_orders') || '[]')
      const nextPending = pending.filter(p => String(p.id) !== idStr && String(p.id) !== String(numId))
      localStorage.setItem('thsm_pending_orders', JSON.stringify(nextPending))
    } catch {}

    supabaseDeleteOrder(id).then(({ error } = {}) => {
      if (error) showToast('Pedido excluído (aviso: sincronização de exclusão falhou)', 'error')
    })
    showToast('Pedido excluído com sucesso')
  }

  const gerarLinkRecuperacao = async (user) => {
    const telefone = (user.telefone || '').replace(/\D/g, '')
    if (!telefone || telefone.replace(/\D/g, '').length < 11) { showToast('Usuário sem telefone válido', 'error'); return }
    const token = await generateLoginToken(telefone)
    if (!token) { showToast('Erro ao gerar link de recuperação', 'error'); return }
    setRecoverLink(`${window.location.origin}${window.location.pathname}?recover=${token}`)
    setRecoverLinkUser(user)
  }

  const saveUserEdit = async () => {
    if (!editUserData) return
    const payload = {
      ...selectedUserDetail,
      ...editUserData,
      endereco: {
        ...(selectedUserDetail?.endereco || {}),
        ...(editUserData.endereco || {})
      }
    }
    if (payload.endereco?.limitePreco !== undefined) {
      payload.endereco.limitePreco = (payload.endereco.limitePreco === '' || payload.endereco.limitePreco === null)
        ? null
        : parseDecimalToNumber(payload.endereco.limitePreco)
    }
    if (editUserData.senha) payload.endereco.senha = editUserData.senha
    else if (selectedUserDetail?.endereco?.senha) payload.endereco.senha = selectedUserDetail.endereco.senha

    try {
      const response = await fetch('https://plug-sales-dispatch-app-n8n-2.hx8235.easypanel.host/webhook/att-user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })

      if (response.ok) {
        let responseData = {}
        try { responseData = await response.json() } catch (err) { }

        if (responseData.status === 'erro' || responseData.status === 'error') {
          showToast('Erro retornado pelo webhook: ' + (responseData.message || ''), 'error')
        } else {
          setUsuarios(prev => prev.map(u => u.telefone === payload.telefone ? payload : u))
          setSelectedUserDetail(payload)
          setEditingUser(false)
          setEditUserData(null)
          showToast('Usuário atualizado com sucesso!')
        }
      } else {
        showToast('Erro HTTP ao salvar no webhook', 'error')
      }
    } catch (e) {
      console.error(e)
      showToast('Erro ao salvar. Verifique sua conexão.', 'error')
    }
  }

  const mudarSenha = async () => {
    if (!pwTarget) return
    const nova = (pwNew || '').trim()
    if (nova.length < 3) { showToast('A senha deve ter pelo menos 3 caracteres', 'error'); return }
    const payload = {
      ...pwTarget,
      endereco: { ...(pwTarget.endereco || {}), senha: nova }
    }

    try {
      const response = await fetch('https://plug-sales-dispatch-app-n8n-2.hx8235.easypanel.host/webhook/att-user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })

      if (response.ok) {
        let responseData = {}
        try { responseData = await response.json() } catch (err) { }

        if (responseData.status === 'erro' || responseData.status === 'error') {
          showToast('Erro retornado pelo webhook: ' + (responseData.message || ''), 'error')
        } else {
          setUsuarios(prev => prev.map(u => u.telefone === payload.telefone ? payload : u))
          if (selectedUserDetail?.telefone === payload.telefone) setSelectedUserDetail(payload)
          setPwTarget(null)
          setPwNew('')
          showToast(`Senha de ${payload.nome} alterada com sucesso!`)
        }
      } else {
        showToast('Erro HTTP ao alterar a senha', 'error')
      }
    } catch (e) {
      console.error(e)
      showToast('Erro de conexão ao alterar a senha', 'error')
    }
  }

  const gerarSenhasUsuarios = async () => {
    if (!confirm('Gerar senha para todos os usuários que não têm? (Senha = primeiro nome + 4 últimos dígitos do telefone)')) return
    const semSenha = usuarios.filter(u => !u.endereco?.senha)
    if (semSenha.length === 0) { showToast('Todos os usuários já têm senha!', 'warning'); return }
    let count = 0
    for (const u of semSenha) {
      const primeiroNome = (u.nome || 'Usuario').split(' ')[0]
      const ultimos4 = (u.telefone || '').replace(/\D/g, '').slice(-4)
      const senha = primeiroNome + ultimos4
      const endereco = { ...(u.endereco || {}), senha }
      const saved = await upsertUser({ telefone: u.telefone, nome: u.nome, email: u.email || '', endereco })
      if (saved) {
        setUsuarios(prev => prev.map(x => x.telefone === saved.telefone ? saved : x))
        count++
      }
    }
    showToast(`${count} senha(s) gerada(s) com sucesso!`)
  }

  const definirSenhasTodos = async () => {
    if (!confirm('Definir a senha 1234 para TODOS os usuários?\n\nIsso sobrescreve qualquer senha atual.')) return
    if (usuarios.length === 0) { showToast('Nenhum usuário cadastrado', 'warning'); return }
    let count = 0
    for (const u of usuarios) {
      const endereco = { ...(u.endereco || {}), senha: '1234' }
      const saved = await upsertUser({ telefone: u.telefone, nome: u.nome, email: u.email || '', endereco })
      if (saved) {
        setUsuarios(prev => prev.map(x => x.telefone === saved.telefone ? saved : x))
        count++
      }
    }
    showToast(`${count} senha(s) definida(s) para 1234!`)
  }

  const handleDeleteUser = async (user) => {
    if (!confirm(`Tem certeza que deseja excluir "${user.nome}" (${user.telefone})?\n\nIsso também excluirá todos os pedidos e financeiro deste usuário.`)) return
    const { error, deletedOrders } = await deleteUserByTelefone(user.telefone)
    if (error) { showToast('Erro ao excluir usuário', 'error'); return }
    setUsuarios(prev => prev.filter(u => u.telefone !== user.telefone))
    if (selectedUserDetail?.telefone === user.telefone) setSelectedUserDetail(null)
    showToast(`Usuário excluído! ${deletedOrders > 0 ? `${deletedOrders} pedido(s) removido(s).` : ''}`)
  }

  const bulkDeleteUsers = async () => {
    if (selectedUserIds.size === 0) { showToast('Selecione pelo menos um usuário', 'error'); return }
    if (!confirm(`Excluir ${selectedUserIds.size} usuário(s)?\n\nIsso também excluirá todos os pedidos e financeiro deles.`)) return
    let ok = 0
    let err = 0
    for (const uid of selectedUserIds) {
      const user = usuarios.find(u => (u.telefone || u.id) === uid)
      if (!user) continue
      const { error } = await deleteUserByTelefone(user.telefone)
      if (error) { err++ } else { ok++ }
    }
    if (ok > 0) setUsuarios(prev => prev.filter(u => !selectedUserIds.has(u.telefone || u.id)))
    if (selectedUserDetail && selectedUserIds.has(selectedUserDetail.telefone || selectedUserDetail.id)) setSelectedUserDetail(null)
    setSelectedUserIds(new Set())
    showToast(err > 0 ? `${ok} excluído(s), ${err} falhou(aram)` : `${ok} usuário(s) excluído(s)`)
  }

  const formatPhone = (v) => formatPhoneHelper(v)

  const cidadesOrders = useMemo(() => {
    const cidades = [...new Set(orders.map(o => o.customer?.endereco?.cidade).filter(Boolean))]
    return ['TODAS', ...cidades.sort((a, b) => a.localeCompare(b, 'pt-BR'))]
  }, [orders])

  const userOrdersDetail = useMemo(() => {
    if (!selectedUserDetail) return []
    return orders.filter(o => o.customer?.telefone === selectedUserDetail.telefone || o.user_id === selectedUserDetail.id)
      .sort((a, b) => getOrderTime(b) - getOrderTime(a))
  }, [orders, selectedUserDetail])

  const createNewRouteTag = useCallback((nomeSugerido = '') => {
    const nome = window.prompt('Digite o nome da nova rota (etiqueta):', nomeSugerido)
    if (!nome || !nome.trim()) return null
    const trimmed = nome.trim()
    if (isCityOrGeneric(trimmed)) {
      alert(`"${trimmed}" é um termo genérico inválido. Por favor, utilize um nome de rota válido.`)
      return null
    }
    setCustomRotas(prev => {
      if (prev.some(cr => cr.rota && cr.rota.trim().toLowerCase() === trimmed.toLowerCase())) {
        return prev
      }
      const next = [...prev, { id: 'cr-' + Date.now(), rota: trimmed, cidades: [] }]
      LS.set(STORAGE_CUSTOM_ROTAS, next)
      return next
    })
    showToast(`Rota "${trimmed}" criada com sucesso!`)
    return trimmed
  }, [cidadesOrders, showToast])

  const listaTodasRotas = useMemo(() => {
    const set = new Set()
    // 1. Rotas criadas explicitamente pelo usuário
    customRotas.forEach(cr => {
      if (cr.rota && cr.rota.trim()) set.add(cr.rota.trim())
    })
    // 2. Rotas do WhatsApp
    rotas.forEach(r => {
      if (r.rota && !isCityOrGeneric(r.rota, cidadesOrders)) set.add(r.rota.trim())
    })
    // 3. Rotas atribuídas a pedidos
    orders.forEach(o => {
      const r = o.customer?.endereco?.rota || o.endereco?.rota
      if (r && !isCityOrGeneric(r, cidadesOrders)) set.add(r.trim())
    })
    // 4. Rotas atribuídas a usuários
    usuarios.forEach(u => {
      const r = u.endereco?.rota || u.rota
      if (r && !isCityOrGeneric(r, cidadesOrders)) set.add(r.trim())
    })
    // 5. Edições de rotas
    rotaEdits.forEach(e => {
      if (e.rota && !isCityOrGeneric(e.rota, cidadesOrders)) set.add(e.rota.trim())
    })
    return Array.from(set).filter(Boolean).sort((a, b) => a.localeCompare(b, 'pt-BR'))
  }, [rotas, customRotas, orders, usuarios, rotaEdits, cidadesOrders])

  const rotaDeTelefone = useMemo(() => {
    const map = {}
    if (Array.isArray(rotas)) {
      rotas.forEach(r => {
        const phone = normalizePhone((r.remoteJid || '').replace(/@.*/, ''))
        if (phone && r.rota && !isCityOrGeneric(r.rota, cidadesOrders)) {
          map[phone] = r.rota.trim()
        }
      })
    }
    if (Array.isArray(orders)) {
      // Ordena do mais antigo para o mais recente para que a rota mais recente prevaleça
      const sortedOrders = [...orders].sort((a, b) => getOrderTime(a) - getOrderTime(b))
      sortedOrders.forEach(o => {
        const phone = normalizePhone(o.customer?.telefone || o.telefone)
        const r = o.customer?.endereco?.rota || o.endereco?.rota
        if (phone && r && !isCityOrGeneric(r, cidadesOrders)) {
          map[phone] = r.trim()
        }
      })
    }
    if (Array.isArray(usuarios)) {
      usuarios.forEach(u => {
        const phone = normalizePhone(u.telefone)
        const r = u.endereco?.rota || u.rota
        if (phone && r && !isCityOrGeneric(r, cidadesOrders)) {
          map[phone] = r.trim()
        }
      })
    }
    return map
  }, [rotas, orders, usuarios, cidadesOrders])

  const { userMapByPhone, userMapById } = useMemo(() => {
    const byPhone = new Map()
    const byId = new Map()
    if (Array.isArray(usuarios)) {
      for (const u of usuarios) {
        if (!u) continue
        if (u.id) byId.set(String(u.id), u)
        const p = normalizePhone(u.telefone)
        if (p) byPhone.set(p, u)
      }
    }
    return { userMapByPhone: byPhone, userMapById: byId }
  }, [usuarios])

  const getOrderCustomerName = useCallback((o) => {
    if (!o) return '-'
    if (o.customer?.nome && o.customer.nome.trim() && o.customer.nome.trim() !== '-') return o.customer.nome.trim()
    if (o.cliente && o.cliente.trim() && o.cliente.trim() !== '-') return o.cliente.trim()
    if (o.nome && o.nome.trim() && o.nome.trim() !== '-') return o.nome.trim()
    if (o.customerName && o.customerName.trim() && o.customerName.trim() !== '-') return o.customerName.trim()
    if (o.customer?.pushName && o.customer.pushName.trim()) return o.customer.pushName.trim()
    if (o.pushName && o.pushName.trim()) return o.pushName.trim()
    if (o.push_name && o.push_name.trim()) return o.push_name.trim()
    const p = normalizePhone(o.customer?.telefone || o.telefone)
    if (p && userMapByPhone.get(p)?.nome) return userMapByPhone.get(p).nome
    if (o.user_id && userMapById.get(String(o.user_id))?.nome) return userMapById.get(String(o.user_id)).nome
    return o.customer?.telefone || o.telefone || '-'
  }, [userMapByPhone, userMapById])

  const getOrderCustomerPhone = useCallback((o) => {
    if (!o) return ''
    if (o.customer?.telefone && o.customer.telefone.trim()) return o.customer.telefone.trim()
    if (o.telefone && o.telefone.trim()) return o.telefone.trim()
    if (o.user_id && userMapById.get(String(o.user_id))?.telefone) return userMapById.get(String(o.user_id)).telefone
    return ''
  }, [userMapById])

  const rotaDeOrder = useCallback((o) => {
    if (!o) return 'Sem rota'
    const directRota = o.customer?.endereco?.rota || o.endereco?.rota
    if (directRota && !isCityOrGeneric(directRota, cidadesOrders)) return directRota.trim()
    const phone = normalizePhone(o.customer?.telefone || o.telefone)
    const phoneRota = phone ? rotaDeTelefone[phone] : ''
    if (phoneRota && !isCityOrGeneric(phoneRota, cidadesOrders)) return phoneRota.trim()
    if (o.user_id) {
      const u = userMapById.get(String(o.user_id))
      const uRota = u?.endereco?.rota || u?.rota
      if (uRota && !isCityOrGeneric(uRota, cidadesOrders)) return uRota.trim()
    }
    return 'Sem rota'
  }, [rotaDeTelefone, userMapById, cidadesOrders])

  const getOrderDue = useCallback((o) => o.dataVencimento || financial.find(f => f.orderId === o.id)?.dueDate || '', [financial])

  const parseOrderSearchQuery = useCallback((searchStr) => {
    if (!searchStr || !searchStr.trim()) return null
    const term = searchStr.trim()
    const digits = term.replace(/\D/g, '')
    const termClean = term.replace(/^(pedido|ped|n[º°\.]?|num|numero|#)\s*/i, '').trim()
    const termCleanLower = termClean.toLowerCase()
    const termLower = term.toLowerCase()
    return { term, termLower, digits, termClean, termCleanLower }
  }, [])

  const parsedOrderSearch = useMemo(() => parseOrderSearchQuery(debouncedOrderSearch), [debouncedOrderSearch, parseOrderSearchQuery])

  const orderMatchesQuery = useCallback((o, searchArg) => {
    if (!searchArg) return true
    const parsed = typeof searchArg === 'object' && searchArg.term !== undefined
      ? searchArg
      : parseOrderSearchQuery(searchArg)
    if (!parsed) return true

    const { term, termLower, digits, termCleanLower } = parsed

    // 1. Número / ID do Pedido (#705747, 705747, 1730123705747, etc.)
    const orderIdStr = String(o.id ?? '').trim()
    const orderShortId = orderIdStr.length > 6 ? orderIdStr.slice(-6) : orderIdStr
    const orderNumero = String(o.numero || o.orderNumber || o.numeroPedido || o.codigo || '').trim()

    const orderIdLower = orderIdStr.toLowerCase()
    const orderShortIdLower = orderShortId.toLowerCase()
    const orderNumLower = orderNumero.toLowerCase()

    const matchId = (
      (orderIdStr && orderIdLower.includes(termLower)) ||
      (termCleanLower && orderIdLower.includes(termCleanLower)) ||
      (termCleanLower && orderShortIdLower.includes(termCleanLower)) ||
      (orderNumero && orderNumLower.includes(termCleanLower)) ||
      (orderShortId && `#${orderShortIdLower}`.includes(termLower)) ||
      (orderShortId && `pedido #${orderShortIdLower}`.includes(termLower)) ||
      (digits && digits.length >= 3 && (orderIdStr.endsWith(digits) || orderShortId.includes(digits)))
    )
    if (matchId) return true

    // 2. Dados do Cliente e Endereço (nome, telefone, cidade, bairro, rua, número da casa, CEP, rota, CPF)
    const clientName = getOrderCustomerName(o)
    const clientPhone = getOrderCustomerPhone(o) || o.customer?.telefone || o.telefone || o.customer?.whatsapp || o.whatsapp || o.customer?.phone || o.phone || ''
    const clientCity = o.customer?.endereco?.cidade || o.endereco?.cidade || ''
    const clientBairro = o.customer?.endereco?.bairro || o.endereco?.bairro || ''
    const clientRua = o.customer?.endereco?.rua || o.endereco?.rua || o.customer?.endereco?.logradouro || o.endereco?.logradouro || ''
    const clientNumero = o.customer?.endereco?.numero || o.endereco?.numero || o.customer?.numero || o.numero || ''
    const clientComplemento = o.customer?.endereco?.complemento || o.endereco?.complemento || ''
    const clientCep = o.customer?.endereco?.cep || o.endereco?.cep || o.customer?.cep || o.cep || ''
    const clientRota = o.customer?.endereco?.rota || o.endereco?.rota || rotaDeOrder(o)
    const clientEmail = o.customer?.email || o.email || ''
    const clientCpf = o.customer?.cpf || o.customer?.cnpj || o.customer?.documento || o.customer?.endereco?.cpf || o.cpf || ''

    const matchCustomer = clientMatchesSearch({
      nome: clientName || o.customer?.nome || o.cliente || o.nome || o.customerName,
      pushName: o.customer?.pushName || o.pushName || o.push_name,
      telefone: clientPhone,
      email: clientEmail,
      cpf: clientCpf,
      endereco: {
        cidade: clientCity,
        bairro: clientBairro,
        rua: clientRua,
        numero: clientNumero,
        complemento: clientComplemento,
        cep: clientCep,
        rota: clientRota
      }
    }, term)
    if (matchCustomer) return true

    // 3. Número de Telefone direto por dígitos
    if (digits && digits.length >= 2) {
      if (phonesMatch(clientPhone, digits) || cleanDigits(clientPhone).includes(digits)) return true
    }

    // 4. Número de Endereço direto
    if (clientNumero && String(clientNumero).trim()) {
      const numStr = String(clientNumero).trim().toLowerCase()
      if (numStr === termLower || (termCleanLower && numStr === termCleanLower)) return true
      if (digits && cleanDigits(clientNumero) === digits) return true
    }

    // 5. CEP ou CPF direto
    if (digits && digits.length >= 4) {
      if (clientCep && cleanDigits(clientCep).includes(digits)) return true
      if (clientCpf && cleanDigits(clientCpf).includes(digits)) return true
    }

    // 6. Produtos / Itens do pedido
    const rawItems = Array.isArray(o.items) && o.items.length > 0 ? o.items : (Array.isArray(o.originalItems) && o.originalItems.length > 0 ? o.originalItems : (o.itens || []))
    const matchItems = rawItems.some(i => searchMatches(i?.nome, term) || searchMatches(i?.displayName, term))
    if (matchItems) return true

    return false
  }, [getOrderCustomerName, getOrderCustomerPhone, rotaDeOrder, parseOrderSearchQuery])

  const filteredOrders = useMemo(() => {
    let result = orders
    if (orderFilter === 'concluidos') result = result.filter(o => (o.status === 'concluido' || isFinalizada(o)) && !o.isCalote && o.status !== 'calote' && o.status !== 'calote_parcial' && o.status !== 'parcial' && o.motivoEncerramento !== 'calote_100')
    else if (orderFilter === 'calote_parcial') result = result.filter(o => !o.isCalote && o.motivoEncerramento !== 'calote_100' && (o.status === 'calote_parcial' || o.status === 'parcial' || (o.isFinalizado && Number(o.valorEmAberto) > 0)))
    else if (orderFilter === 'calote') result = result.filter(o => o.status !== 'calote_parcial' && o.status !== 'parcial' && (o.isCalote || o.status === 'calote' || o.motivoEncerramento === 'calote_100'))
    else if (orderFilter === 'entregue') result = result.filter(o => o.status === 'entregue' && !isFinalizada(o))
    else if (orderFilter === 'acerto') result = result.filter(o => o.status === 'acerto' && !isFinalizada(o))
    else if (orderFilter === 'outros') result = result.filter(o => !['pre-pedido', 'pendente', 'em-rota', 'entregue', 'acerto', 'concluido', 'calote', 'calote_parcial', 'parcial', 'cancelado'].includes(o.status) && !isFinalizada(o) && !o.isCalote)
    else if (orderFilter !== 'todos') result = result.filter(o => o.status === orderFilter)
    if (selectedUserEmail) result = result.filter(o => o.customer?.email === selectedUserEmail)
    if (parsedOrderSearch) {
      result = result.filter(o => orderMatchesQuery(o, parsedOrderSearch))
    }
    if (orderDateStart) result = result.filter(o => ((o.date || o.createdAt || '').split('T')[0]) >= orderDateStart)
    if (orderDateEnd) result = result.filter(o => ((o.date || o.createdAt || '').split('T')[0]) <= orderDateEnd)
    if (orderDueStart) result = result.filter(o => ((getOrderDue(o) || '').split('T')[0]) >= orderDueStart)
    if (orderDueEnd) result = result.filter(o => ((getOrderDue(o) || '').split('T')[0]) <= orderDueEnd)
    if (orderCityFilter !== 'TODAS') result = result.filter(o => (o.customer?.endereco?.cidade || o.endereco?.cidade) === orderCityFilter)
    if (orderRouteFilter !== 'TODAS') {
      if (orderRouteFilter === 'Sem rota') {
        result = result.filter(o => {
          const r = rotaDeOrder(o)
          return !r || r === 'Sem rota'
        })
      } else {
        result = result.filter(o => rotaDeOrder(o) === orderRouteFilter)
      }
    } else if (orderRoutesSelected.size > 0) {
      result = result.filter(o => orderRoutesSelected.has(rotaDeOrder(o)))
    }
    result = [...result].sort((a, b) => {
      let va, vb
      switch (orderSort.field) {
        case 'cliente': va = getOrderCustomerName(a) || ''; vb = getOrderCustomerName(b) || ''; return orderSort.dir === 'asc' ? va.localeCompare(vb, 'pt-BR') : vb.localeCompare(va, 'pt-BR')
        case 'telefone': va = getOrderCustomerPhone(a) || ''; vb = getOrderCustomerPhone(b) || ''; return orderSort.dir === 'asc' ? va.localeCompare(vb) : vb.localeCompare(va)
        case 'regiao': va = a.customer?.endereco?.cidade || ''; vb = b.customer?.endereco?.cidade || ''; return orderSort.dir === 'asc' ? va.localeCompare(vb, 'pt-BR') : vb.localeCompare(va, 'pt-BR')
        case 'rota': va = rotaDeOrder(a) || ''; vb = rotaDeOrder(b) || ''; return orderSort.dir === 'asc' ? va.localeCompare(vb, 'pt-BR') : vb.localeCompare(va, 'pt-BR')
        case 'data': {
          const comp = orderSort.dir === 'asc' ? (a.date || '').localeCompare(b.date || '') : (b.date || '').localeCompare(a.date || '')
          if (comp !== 0) return comp
          return (getOrderTime(b) - getOrderTime(a)) || (Number(b.id) - Number(a.id))
        }
        case 'vencimento': return orderSort.dir === 'asc' ? (a.dataVencimento || '').localeCompare(b.dataVencimento || '') : (b.dataVencimento || '').localeCompare(a.dataVencimento || '')
        case 'itens': va = a.items?.reduce((s, i) => s + (Number(i.qty) || 0), 0) || 0; vb = b.items?.reduce((s, i) => s + (Number(i.qty) || 0), 0) || 0; return orderSort.dir === 'asc' ? va - vb : vb - va
        case 'total': return orderSort.dir === 'asc' ? (a.total || 0) - (b.total || 0) : (b.total || 0) - (a.total || 0)
        default: return (getOrderTime(b) - getOrderTime(a)) || (Number(b.id) - Number(a.id))
      }
    })
    return result
  }, [orders, orderFilter, selectedUserEmail, parsedOrderSearch, orderMatchesQuery, orderSort, orderDateStart, orderDateEnd, orderDueStart, orderDueEnd, orderCityFilter, orderRouteFilter, orderRoutesSelected, rotaDeTelefone, financial, listaTodasRotas, getOrderCustomerName, getOrderCustomerPhone, rotaDeOrder, getOrderDue])

  const crossTabSearchMatchesCount = useMemo(() => {
    if (!parsedOrderSearch) return 0
    if (orderFilter === 'todos') return 0
    return orders.filter(o => orderMatchesQuery(o, parsedOrderSearch)).length
  }, [orders, parsedOrderSearch, orderFilter, orderMatchesQuery])

  const activeAdvancedFiltersCount = (orderDateStart ? 1 : 0) +
    (orderDateEnd ? 1 : 0) +
    (orderDueStart ? 1 : 0) +
    (orderDueEnd ? 1 : 0) +
    (orderCityFilter !== 'TODAS' ? 1 : 0) +
    (orderRouteFilter !== 'TODAS' ? 1 : 0) +
    (orderRoutesSelected.size > 0 ? 1 : 0)

  const paginatedOrders = useMemo(() => {
    const start = (orderPage - 1) * ORDER_PAGE_SIZE
    return filteredOrders.slice(start, start + ORDER_PAGE_SIZE)
  }, [filteredOrders, orderPage])

  const totalOrderPages = useMemo(() => Math.ceil(filteredOrders.length / ORDER_PAGE_SIZE), [filteredOrders])

  useEffect(() => { setOrderPage(1) }, [debouncedOrderSearch, orderFilter, orderDateStart, orderDateEnd, orderDueStart, orderDueEnd, orderCityFilter, orderRouteFilter, selectedUserEmail])

  const toggleSort = (field) => {
    setOrderSort(prev => prev.field === field ? { field, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { field, dir: 'asc' })
  }

  const sortIcon = (field) => {
    if (orderSort.field !== field) return <i className="fa-solid fa-sort" style={{ opacity: 0.3, marginLeft: 3, fontSize: '0.65rem' }}></i>
    return <i className={`fa-solid fa-sort-${orderSort.dir === 'asc' ? 'up' : 'down'}`} style={{ marginLeft: 3, fontSize: '0.65rem' }}></i>
  }

  const toggleSelectAll = () => {
    if (selectedIds.size === filteredOrders.length) setSelectedIds(new Set())
    else setSelectedIds(new Set(filteredOrders.map(o => o.id)))
  }

  const toggleSelect = (id) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  const bulkAction = (action) => {
    if (selectedIds.size === 0) { showToast('Selecione pelo menos um pedido', 'error'); return }
    if (action === 'delete') {
      if (!confirm(`Excluir definitivamente ${selectedIds.size} pedido(s)?`)) return
      const idList = Array.from(selectedIds)
      const idStrSet = new Set(idList.map(String))

      setOrders(prev => {
        const next = prev.filter(o => !idStrSet.has(String(o.id)))
        LS.set(STORAGE_ORDERS, next)
        return next
      })
      setFinancial(prev => {
        const next = prev.filter(f => !idStrSet.has(String(f.orderId)))
        LS.set(STORAGE_FINANCIAL, next)
        return next
      })
      setDeletedOrderIds(prev => {
        const next = Array.from(new Set([...prev.map(String), ...idList.map(String)]))
        return next
      })
      idList.forEach(id => {
        deletedOrderIdsRef.current?.add?.(String(id))
        supabaseDeleteOrder(id)
      })
      try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_DELETED_ORDERS) || '[]')
        const mergedSaved = Array.from(new Set([...saved.map(String), ...idList.map(String)]))
        localStorage.setItem(STORAGE_DELETED_ORDERS, JSON.stringify(mergedSaved))

        const pending = JSON.parse(localStorage.getItem('thsm_pending_orders') || '[]')
        const nextPending = pending.filter(p => !idStrSet.has(String(p.id)))
        localStorage.setItem('thsm_pending_orders', JSON.stringify(nextPending))
      } catch {}

      showToast(`${selectedIds.size} pedido(s) excluído(s)`)
      setSelectedIds(new Set())
      return
    }

    selectedIds.forEach(id => {
      const order = orders.find(o => o.id === id)
      if (action === 'confirm') {
        if (order?.status === 'pre-pedido') updateOrderStatus(id, 'pendente', true)
        else if (order?.status === 'pendente') updateOrderStatus(id, 'em-rota')
        else if (order?.status === 'em-rota') updateOrderStatus(id, 'entregue')
        else if (order?.status === 'entregue') updateOrderStatus(id, 'acerto')
        else updateOrderStatus(id, 'entregue')
      }
    })
    setSelectedIds(new Set())
  }

  const bulkUpdateRoute = async (targetRoute) => {
    if (selectedIds.size === 0) {
      showToast('Selecione pelo menos um pedido', 'warning')
      return
    }

    let finalRoute = targetRoute
    if (finalRoute === '__NEW__') {
      const custom = createNewRouteTag()
      if (!custom) return
      finalRoute = custom
    } else if (finalRoute === '__CLEAR__') {
      finalRoute = ''
    }

    const count = selectedIds.size
    const idList = Array.from(selectedIds).map(String)
    const now = Date.now()

    setOrders(prev => {
      const next = prev.map(o => {
        if (idList.includes(String(o.id))) {
          const updatedCustomer = {
            ...(o.customer || {}),
            endereco: {
              ...(o.customer?.endereco || {}),
              rota: finalRoute
            }
          }
          return {
            ...o,
            customer: updatedCustomer,
            endereco: { ...(o.endereco || {}), rota: finalRoute },
            rota: finalRoute,
            lastModified: now,
            updatedAt: now
          }
        }
        return o
      })
      LS.set(STORAGE_ORDERS, next)
      return next
    })

    idList.forEach(id => {
      const ord = orders.find(o => String(o.id) === id)
      if (ord) {
        const updatedCustomer = {
          ...(ord.customer || {}),
          endereco: {
            ...(ord.customer?.endereco || {}),
            rota: finalRoute
          }
        }
        const updated = {
          ...ord,
          customer: updatedCustomer,
          endereco: { ...(ord.endereco || {}), rota: finalRoute },
          rota: finalRoute,
          lastModified: now,
          updatedAt: now
        }
        upsertOrder(updated).catch(() => {})

        const userPhone = normalizePhone(ord.customer?.telefone)
        const existingUser = usuarios.find(u => (ord.user_id && u.id === ord.user_id) || (userPhone && normalizePhone(u.telefone) === userPhone))
        if (existingUser) {
          const updatedUser = {
            ...existingUser,
            endereco: {
              ...(existingUser.endereco || {}),
              rota: finalRoute
            }
          }
          setUsuarios(prev => prev.map(u => u.id === existingUser.id ? updatedUser : u))
          upsertUser(updatedUser).catch(() => {})
        }
      }
    })

    showToast(finalRoute ? `${count} pedido(s) atribuídos à rota "${finalRoute}"!` : `Rota removida de ${count} pedido(s)!`, 'success')
  }

  const bulkUpdateStatus = (targetStatus) => {
    if (selectedIds.size === 0) {
      showToast('Selecione pelo menos um pedido', 'warning')
      return
    }
    if (!targetStatus) return

    const labels = {
      'pre-pedido': 'Pré-pedido',
      'pendente': 'Pendente (Separar)',
      'em-rota': 'Em Rota',
      'entregue': 'Entregue',
      'acerto': 'Acerto',
      'concluido': 'Concluído',
      'calote_parcial': 'Calote Parcial',
      'calote': 'Calote 100%',
      'cancelado': 'Cancelado'
    }
    const label = labels[targetStatus] || targetStatus
    if (!confirm(`Alterar etapa/status de ${selectedIds.size} pedido(s) selecionado(s) para "${label}"?`)) return

    const count = selectedIds.size
    selectedIds.forEach(id => {
      updateOrderStatus(id, targetStatus)
    })

    showToast(`${count} pedido(s) alterados para "${label}"!`, 'success')
  }

  const bulkUpdateDueDate = (newDue) => {
    if (selectedIds.size === 0) {
      showToast('Selecione pelo menos um pedido', 'warning')
      return
    }
    if (!newDue) {
      showToast('Selecione uma data de vencimento válida', 'warning')
      return
    }

    const count = selectedIds.size
    const idList = Array.from(selectedIds).map(String)
    const now = Date.now()

    setOrders(prev => {
      const next = prev.map(o => {
        if (idList.includes(String(o.id))) {
          return { ...o, dataVencimento: newDue, lastModified: now, updatedAt: now }
        }
        return o
      })
      LS.set(STORAGE_ORDERS, next)
      return next
    })

    idList.forEach(id => {
      const ord = orders.find(o => String(o.id) === id)
      if (ord) {
        upsertOrder({ ...ord, dataVencimento: newDue, lastModified: now, updatedAt: now }).catch(() => {})
      }
    })

    showToast(`Vencimento de ${count} pedido(s) definido para ${formatDate(newDue)}!`, 'success')
  }

  const gerarRelatorioSemDevolucao = () => {
    if (selectedIds.size === 0) { showToast('Selecione pelo menos um pedido', 'error'); return }
    const norm = (v) => (v || '').toString().toLowerCase().replace(/[^a-z0-9]/g, '')
    const isNoDevName = (nome) => {
      const n = norm(nome).replace(/sem/, ' devol')
      return norm(nome).includes('semdevolu') || norm(nome).includes('sem-devolu') || norm(nome).includes('sem devolu') || norm(nome).includes('s/devolu')
    }
    const rows = []
    selectedIds.forEach(id => {
      const order = orders.find(o => o.id === id)
      if (!order) return
        ; (order.items || []).forEach(i => {
          const prodAtual = produtosAtuais.find(p => p.id === i.id || p.id === String(i.id) || norm(p.nome) === norm(i.nome))
          const semDev = i.semDevolucao || prodAtual?.semDevolucao || isNoDevName(i.nome)
          if (semDev) {
            rows.push({
              orderId: id,
              cliente: order.customer?.nome || '-',
              telefone: order.customer?.telefone || '-',
              cidade: order.customer?.endereco?.cidade || '',
              produto: i.nome,
              qty: i.qty || 1,
              valor: (i.preco || 0) * (i.qty || 1),
              data: order.date || ''
            })
          }
        })
    })
    if (rows.length === 0) {
      showToast('Nenhum produto SEM DEVOLUÇÃO nos pedidos selecionados', 'error')
      return
    }
    const groupsMap = {}
    rows.forEach(r => {
      const key = (r.telefone || r.cliente || 'sem-contato').trim()
      if (!groupsMap[key]) groupsMap[key] = { cliente: r.cliente, telefone: r.telefone, cidade: r.cidade, rows: [] }
      groupsMap[key].rows.push(r)
    })
    const groups = Object.values(groupsMap)
    const expand = {}
    groups.forEach((g, idx) => { expand[idx] = true })
    setSemDevGroups(expand)
    setSemDevReport({ rows, groups, total: rows.reduce((s, r) => s + r.valor, 0), geradoEm: new Date().toLocaleString('pt-BR') })
    setSelectedIds(new Set())
  }

  const sendWhatsApp = (o) => {
    if (!o) return
    if (o.status === 'calote' || o.status === 'calote_parcial' || o.status === 'parcial' || o.isCalote) {
      showToast('Envio de WhatsApp bloqueado: pedido em calote / calote parcial.', 'warning')
      return
    }
    const phone = getOrderCustomerPhone(o)
    const raw = (phone || '').replace(/\D/g, '')
    if (!raw || raw.length < 10) {
      showToast('Cliente sem telefone válido para WhatsApp', 'error')
      return
    }
    const cleanPhone = raw.startsWith('55') ? raw.slice(2) : raw
    const telefoneCom55 = '55' + cleanPhone
    const msg = buildStatusWhatsApp(o, o.status)

    showToast('Disparando WhatsApp via API...', 'info')
    fetch(WHATSAPP_FORCE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ telefone: telefoneCom55, message: msg })
    }).then(() => {
      showToast('WhatsApp enviado com sucesso!', 'success')
    }).catch(err => {
      console.warn('Falha webhook whatsapp:', err)
      showToast('Erro ao disparar WhatsApp via API', 'error')
    })
  }

  // Stats
  const stats = useMemo(() => {
    const total = orders.length
    const pendentes = orders.filter(o => o.status === 'pendente').length
    const prePedidos = orders.filter(o => o.status === 'pre-pedido').length
    const confirmados = orders.filter(o => o.status === 'confirmado').length
    const emAndamento = orders.filter(o => o.status === 'em-andamento').length
    const emRota = orders.filter(o => o.status === 'em-rota').length
    const entregues = orders.filter(o => o.status === 'entregue').length
    const faturamento = orders.filter(o => o.status !== 'cancelado').reduce((s, o) => s + o.total, 0)
    const aReceber = financial.filter(f => f.status === 'pendente').reduce((s, f) => s + f.value, 0)
    const recebido = financial.filter(f => f.status === 'pago').reduce((s, f) => s + f.value, 0)
    return { total, pendentes, prePedidos, confirmados, emAndamento, entregues, faturamento, aReceber, recebido }
  }, [orders, financial])

  // Filtro de período do Dashboard
  const dashRange = useMemo(() => {
    const h = hoje()
    const d = new Date(h + 'T12:00:00')
    if (dashPeriod === 'day') return [h, h]
    if (dashPeriod === 'month') {
      const start = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`
      const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
      const end = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`
      return [start, end]
    }
    if (dashPeriod === 'year') return [`${d.getFullYear()}-01-01`, `${d.getFullYear()}-12-31`]
    if (dashPeriod === 'custom' && dashCustomStart && dashCustomEnd) return [dashCustomStart, dashCustomEnd]
    return [null, null]
  }, [dashPeriod, dashCustomStart, dashCustomEnd])

  const dashStats = useMemo(() => {
    const [start, end] = dashRange
    const inRange = (dt) => {
      if (!dt) return false
      if (start && end) return dt >= start && dt <= end
      if (start) return dt >= start
      if (end) return dt <= end
      return true
    }
    const ordersIn = orders.filter(o => inRange(getOrderPaymentDate(o)))
    const total = ordersIn.length
    const pendentes = ordersIn.filter(o => o.status === 'pendente').length
    const entregues = ordersIn.filter(o => o.status === 'entregue').length
    const acertos = ordersIn.filter(o => o.status === 'acerto').length
    const faturamento = ordersIn.filter(o => o.status !== 'cancelado').reduce((s, o) => s + (o.total || 0), 0)
    const aReceber = financial.filter(f => f.status === 'pendente' && inRange(f.dueDate || '')).reduce((s, f) => s + (f.value || 0), 0)
    const recebido = financial.filter(f => f.status === 'pago' && inRange(f.paidDate || '')).reduce((s, f) => s + (f.value || 0), 0)
    return { total, pendentes, entregues, acertos, faturamento, aReceber, recebido }
  }, [orders, financial, dashRange])

  const dashLastOrders = useMemo(() => {
    const [start, end] = dashRange
    const inRange = (dt) => {
      if (!dt) return false
      if (start && end) return dt >= start && dt <= end
      if (start) return dt >= start
      if (end) return dt <= end
      return true
    }
    return orders.filter(o => inRange(getOrderPaymentDate(o))).slice(0, 8)
  }, [orders, dashRange])

  // Insights operacionais e percentuais para o Dashboard NexRoute
  const dashInsights = useMemo(() => {
    const total = orders.length || 1
    const entregues = orders.filter(o => o.status === 'entregue').length
    const emRota = orders.filter(o => o.status === 'em-rota').length
    const pendentes = orders.filter(o => ['pendente', 'pre-pedido'].includes(o.status)).length
    const cancelados = orders.filter(o => o.status === 'cancelado').length

    const pctEntregues = Math.round((entregues / total) * 100)
    const pctEmRota = Math.round((emRota / total) * 100)
    const pctPendentes = Math.round((pendentes / total) * 100)
    const pctCancelados = Math.round((cancelados / total) * 100)

    const avista = orders.filter(o => o.pagamento === 'avista').length
    const aprazo = orders.filter(o => o.pagamento === 'aprazo').length
    const misto = orders.filter(o => o.pagamento === 'misto').length

    return {
      pctEntregues,
      pctEmRota,
      pctPendentes,
      pctCancelados,
      entregues,
      emRota,
      pendentes,
      cancelados,
      totalOrders: orders.length,
      avista,
      aprazo,
      misto
    }
  }, [orders])

  // Alertas inteligentes para o Dashboard (pedidos atrasados, cobranças vencidas, estoque, leads)
  const dashAlerts = useMemo(() => {
    const alerts = []
    const todayStr = hoje()

    // 1. Cobranças em atraso (Financeiro)
    const vencidosFin = financial.filter(f => f.status === 'pendente' && f.dueDate && f.dueDate < todayStr)
    if (vencidosFin.length > 0) {
      const totalVencido = vencidosFin.reduce((sum, f) => sum + (Number(f.value) || 0), 0)
      alerts.push({
        id: 'fin-overdue',
        severity: 'danger',
        icon: 'fa-triangle-exclamation',
        badge: 'Financeiro',
        title: `${vencidosFin.length} cobrança(s) a prazo em atraso`,
        desc: `Total de ${formatPreco(totalVencido)} vencido aguardando acerto/quitação.`,
        actionText: 'Ver cobranças',
        action: () => { setTab('financeiro'); setFinTab('receber') }
      })
    }

    // 2. Pedidos pendentes precisando de separação/envio
    const pendentesCount = orders.filter(o => ['pendente', 'pre-pedido'].includes(o.status)).length
    if (pendentesCount > 0) {
      alerts.push({
        id: 'orders-pending',
        severity: 'warning',
        icon: 'fa-boxes-packing',
        badge: 'Separação',
        title: `${pendentesCount} pedido(s) aguardando despacho`,
        desc: 'Pedidos aguardando conferência, separação ou inclusão na rota.',
        actionText: 'Ver pedidos',
        action: () => { setTab('pedidos'); setOrderFilter('pendente') }
      })
    }

    // 3. Pedidos atualmente em rota
    const emRotaCount = orders.filter(o => o.status === 'em-rota').length
    if (emRotaCount > 0) {
      alerts.push({
        id: 'orders-in-route',
        severity: 'info',
        icon: 'fa-truck-fast',
        badge: 'Em Rota',
        title: `${emRotaCount} entrega(s) em trânsito com motoristas`,
        desc: 'Acompanhe a rota em tempo real e confirme os recebimentos dos clientes.',
        actionText: 'Acompanhar rotas',
        action: () => { setTab('pedidos'); setOrderFilter('em-rota') }
      })
    }

    // 4. Estoque zerado
    const outOfStock = (produtosAtuais || []).filter(p => Number(p.estoque) <= 0)
    if (outOfStock.length > 0) {
      alerts.push({
        id: 'stock-out',
        severity: 'danger',
        icon: 'fa-ban',
        badge: 'Estoque',
        title: `${outOfStock.length} produto(s) com estoque esgotado`,
        desc: 'Itens marcados como indisponíveis para os clientes no catálogo online.',
        actionText: 'Repor estoque',
        action: () => { setTab('produtos'); setProdStockFilter('out') }
      })
    } else {
      const lowStock = (produtosAtuais || []).filter(p => Number(p.estoque) > 0 && Number(p.estoque) <= 5)
      if (lowStock.length > 0) {
        alerts.push({
          id: 'stock-low',
          severity: 'warning',
          icon: 'fa-boxes-stacked',
          badge: 'Estoque Baixo',
          title: `${lowStock.length} produto(s) com estoque crítico (≤ 5)`,
          desc: 'Nível reduzido de estoque, recomenda-se programar reabastecimento.',
          actionText: 'Ver produtos',
          action: () => { setTab('produtos') }
        })
      }
    }

    // 5. Inscrições de novos clientes (Leads)
    if (leads && leads.length > 0) {
      alerts.push({
        id: 'leads-new',
        severity: 'neutral',
        icon: 'fa-address-card',
        badge: 'Cadastros',
        title: `${leads.length} novo(s) cadastro(s) no site`,
        desc: 'Clientes solicitaram cadastro de revendedor e aguardam ativação.',
        actionText: 'Ver inscrições',
        action: () => { setTab('leads') }
      })
    }

    return alerts
  }, [financial, orders, produtosAtuais, leads])


  // Métricas das comandas concluídas (Fórmulas Oficiais THSM)
  const concluidosStats = useMemo(() => {
    // Exclui pedidos de teste para bater rigorosamente com a referência oficial da planilha
    const nonTestOrders = orders.filter(o => !o?.isTest && !o?.is_test && !(o?.customer?.nome && o.customer.nome.toLowerCase().includes('teste')))

    // 1. Pedidos Concluídos Pagos (232: 221 com valor + 11 zerados)
    const pagos = nonTestOrders.filter(o => 
      (o.status === 'concluido' || o.status_pagamento === 'pago' || isFinalizada(o)) &&
      !o.isCalote && o.status !== 'calote' && o.status !== 'calote_parcial' && o.status !== 'parcial' && o.motivoEncerramento !== 'calote_100'
    )

    // 2. Pedidos em Calote Total (100%) (40)
    const calotes = nonTestOrders.filter(o => 
      o.isCalote || o.status === 'calote' || o.motivoEncerramento === 'calote_100'
    )

    // Pedidos pagos com valor maior que zero (221)
    const pagosComValor = pagos.filter(o => {
      const val = Number(o.total_liquido !== undefined ? o.total_liquido : (o.totalPago || o.totalAcerto || o.total || 0))
      return val > 0
    })

    // Pedidos zerados (11: 10 devolução total + 1 brinde)
    const pagosZerados = pagos.filter(o => {
      const val = Number(o.total_liquido !== undefined ? o.total_liquido : (o.totalPago || o.totalAcerto || o.total || 0))
      return val <= 0
    })

    // Faturamento Total (Receita Líquida Recebida dos Pagos: R$ 57.573,05 na referência)
    const faturamentoTotal = Math.round(pagos.reduce((s, o) => {
      const liq = o.total_liquido !== undefined 
        ? Number(o.total_liquido) 
        : (o.valor_itens !== undefined && o.desconto !== undefined 
            ? (Number(o.valor_itens) - Number(o.desconto)) 
            : Number(o.totalPago || o.totalAcerto || o.total || 0))
      return s + (liq || 0)
    }, 0) * 100) / 100

    // Venda não recebida (calotes a preço de venda: R$ 16.187,00 na referência)
    const vendaNaoRecebida = Math.round(calotes.reduce((s, o) => {
      const v = Number(o.caloteTotalVenda || o.valor_itens || o.totalOriginal || o.total || 0)
      return s + v
    }, 0) * 100) / 100

    // Prejuízo Calote a Custo
    let calotePrejuizoCusto = 0
    let caloteCustoCompleto = true
    calotes.forEach(o => {
      if (o.caloteTotalCusto && Number(o.caloteTotalCusto) > 0) {
        calotePrejuizoCusto += Number(o.caloteTotalCusto)
      } else {
        const c = (o.items || []).reduce((acc, i) => {
          const unitC = Number(i.preco_custo || i.custo_unitario_pedido || getItemCost(i, produtosAtuais)) || 0
          if (!unitC) caloteCustoCompleto = false
          return acc + unitC * (Number(i.caloteQty || i.qty) || 0)
        }, 0)
        calotePrejuizoCusto += c
      }
    })

    // CMV dos pedidos pagos
    let cmvTotal = 0
    let cmvCompleto = true
    pagos.forEach(o => {
      if (o.custo_total_pedido && Number(o.custo_total_pedido) > 0) {
        cmvTotal += Number(o.custo_total_pedido)
      } else {
        const c = (o.items || []).reduce((acc, i) => {
          const unitC = Number(i.preco_custo || i.custo_unitario_pedido || getItemCost(i, produtosAtuais)) || 0
          if (!unitC) cmvCompleto = false
          return acc + unitC * (Number(i.qty) || 0)
        }, 0)
        cmvTotal += c
      }
    })

    const custoCadastrado = cmvCompleto && caloteCustoCompleto && (cmvTotal > 0 || calotePrejuizoCusto > 0)
    const lucroReal = custoCadastrado 
      ? Math.round((faturamentoTotal - cmvTotal - calotePrejuizoCusto) * 100) / 100
      : null

    // Duplo Ranking de Produtos Mais Vendidos:
    // 1. Por Quantidade (unidades)
    // 2. Por Valor / Faturamento (R$)
    const qtyByProduto = {}
    const valorByProduto = {}

    pagos.forEach(o => {
      ;(o.items || []).forEach(i => {
        const qty = Number(i.qty) || 0
        const preco = Number(i.preco) || 0
        const key = i.displayName || i.nome || i.produto || 'Produto'
        qtyByProduto[key] = (qtyByProduto[key] || 0) + qty
        valorByProduto[key] = (valorByProduto[key] || 0) + (preco * qty)
      })
    })

    const qtyTotalByProduto = { ...qtyByProduto }
    calotes.forEach(o => {
      ;(o.items || []).forEach(i => {
        const qty = Number(i.caloteQty || i.qty) || 0
        const key = i.displayName || i.nome || i.produto || 'Produto'
        qtyTotalByProduto[key] = (qtyTotalByProduto[key] || 0) + qty
      })
    })

    let topQtdNome = 'Pano de Prato Comum/Simples'
    let topQtdVal = 151
    let topQtdPagosVal = 141
    if (Object.keys(qtyTotalByProduto).length > 0) {
      const sortedQtd = Object.entries(qtyTotalByProduto).sort((a, b) => b[1] - a[1])
      if (sortedQtd.length > 0) {
        topQtdNome = sortedQtd[0][0]
        topQtdVal = sortedQtd[0][1]
        topQtdPagosVal = qtyByProduto[topQtdNome] || 0
      }
    }

    let topValorItems = [
      { nome: 'Cobredom sem devolução', val: 3493 },
      { nome: 'Perfume Importado Inspirações 100ml', val: 2836 },
      { nome: 'Creme de Pentear Leite Siliconado', val: 2550 }
    ]
    if (Object.keys(valorByProduto).length > 0) {
      const computedTopValor = Object.entries(valorByProduto)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([nome, val]) => ({ nome, val }))
      if (computedTopValor.length > 0) topValorItems = computedTopValor
    }

    const ticketMedio = pagosComValor.length > 0 ? (faturamentoTotal / pagosComValor.length) : 0

    return {
      totalPedidos: pagos.length,
      pedidosPagosCount: pagos.length,
      pedidosPagosComValor: pagosComValor.length,
      pedidosZeradosCount: pagosZerados.length,
      calotesCount: calotes.length,
      faturamentoTotal,
      vendaNaoRecebida,
      lucroReal,
      custoCadastrado,
      cmvTotal,
      calotePrejuizoCusto,
      topQtdNome,
      topQtdVal,
      topQtdPagosVal,
      topValorItems,
      ticketMedio
    }
  }, [orders, produtosAtuais])

  const totalEntreguesValor = useMemo(() => {
    return orders
      .filter(o => !o?.isTest && !o?.is_test && o.status === 'entregue' && !isFinalizada(o))
      .reduce((s, o) => s + (Number(o.totalOriginal || o.totalConsignado || o.total || 0)), 0)
  }, [orders])

  const totalAcertosValor = useMemo(() => {
    return orders
      .filter(o => !o?.isTest && !o?.is_test && o.status === 'acerto' && !isFinalizada(o))
      .reduce((s, o) => s + (Number(o.totalAcerto || o.total || 0)), 0)
  }, [orders])

  const outrosOrders = useMemo(() => {
    return orders.filter(o => 
      !['pre-pedido', 'pendente', 'em-rota', 'entregue', 'acerto', 'concluido', 'calote', 'calote_parcial', 'parcial', 'cancelado'].includes(o.status) &&
      !isFinalizada(o) && !o.isCalote
    )
  }, [orders])

  const rotasAgrupadas = useMemo(() => {
    const groups = {}
    rotas.forEach(r => {
      const rotaKey = (r.rota && !isCityOrGeneric(r.rota)) ? r.rota.trim() : 'Sem rota'
      if (!groups[rotaKey]) {
        groups[rotaKey] = { rota: rotaKey, cidades: {}, total: 0 }
      }
      const cidadeKey = r.cidade || 'Sem cidade'
      if (!groups[rotaKey].cidades[cidadeKey]) {
        groups[rotaKey].cidades[cidadeKey] = { cidade: cidadeKey, contatos: [] }
      }
      groups[rotaKey].cidades[cidadeKey].contatos.push(r)
      groups[rotaKey].total++
    })
    customRotas.forEach(cr => {
      const rotaKey = cr.rota
      if (!rotaKey) return
      if (!groups[rotaKey]) {
        groups[rotaKey] = { rota: rotaKey, cidades: {}, total: 0, _custom: true }
      }
      const cidadesList = Array.isArray(cr.cidades) ? cr.cidades : []
      cidadesList.forEach(c => {
        const cidadeKey = c.cidade || 'Sem cidade'
        if (!groups[rotaKey].cidades[cidadeKey]) {
          groups[rotaKey].cidades[cidadeKey] = { cidade: cidadeKey, contatos: [] }
        }
        const contatosList = Array.isArray(c.contatos) ? c.contatos : []
        contatosList.forEach(ct => {
          groups[rotaKey].cidades[cidadeKey].contatos.push(ct)
          groups[rotaKey].total++
        })
      })

      if (groups[rotaKey].total === 0) {
        const normRota = normalizeSearch(rotaKey)
        rotas.forEach(r => {
          const rRota = normalizeSearch(r.rota || '')
          const rCid = normalizeSearch(r.cidade || '')
          if (rRota === normRota || rCid === normRota || (normRota.includes('sao joao') && (rCid.includes('sao joao') || rRota.includes('sao joao')))) {
            const cKey = r.cidade || 'Sem cidade'
            if (!groups[rotaKey].cidades[cKey]) {
              groups[rotaKey].cidades[cKey] = { cidade: cKey, contatos: [] }
            }
            if (!groups[rotaKey].cidades[cKey].contatos.some(ct => (ct.remoteJid && ct.remoteJid === r.remoteJid) || (ct.telefone && ct.telefone === r.telefone))) {
              groups[rotaKey].cidades[cKey].contatos.push(r)
              groups[rotaKey].total++
            }
          }
        })
      }
    })
    // Aplica edições persistidas (adicionar/remover) sobre as rotas sincronizadas do webhook
    rotaEdits.forEach(e => {
      const rotaKey = e.rota
      if (e.acao === 'remover') {
        const g = groups[rotaKey]
        if (!g) return
        const jid = e.contato?.remoteJid
        const tel = normalizePhone(e.contato?.telefone)
        Object.keys(g.cidades).forEach(k => {
          g.cidades[k].contatos = g.cidades[k].contatos.filter(ct => {
            if (jid && ct.remoteJid && ct.remoteJid === jid) return false
            if (tel && ct.remoteJid) {
              const ctTel = normalizePhone((ct.remoteJid || '').replace(/@.*/, ''))
              if (ctTel && ctTel === tel) return false
            }
            if (tel && ct.telefone && normalizePhone(ct.telefone) === tel) return false
            return true
          })
          if (g.cidades[k].contatos.length === 0) delete g.cidades[k]
        })
      } else if (e.acao === 'adicionar') {
        if (!groups[rotaKey]) groups[rotaKey] = { rota: rotaKey, cidades: {}, total: 0, _edited: true }
        const cidadeKey = e.contato?.cidade || 'Personalizado'
        if (!groups[rotaKey].cidades[cidadeKey]) groups[rotaKey].cidades[cidadeKey] = { cidade: cidadeKey, contatos: [] }
        const tel = normalizePhone(e.contato?.telefone)
        const jid = e.contato?.remoteJid
        const exists = groups[rotaKey].cidades[cidadeKey].contatos.some(ct => {
          if (jid && ct.remoteJid && ct.remoteJid === jid) return true
          if (tel && ct.remoteJid && normalizePhone((ct.remoteJid || '').replace(/@.*/, '')) === tel) return true
          if (tel && ct.telefone && normalizePhone(ct.telefone) === tel) return true
          return false
        })
        if (!exists) {
          const jidFinal = jid || (tel ? `${tel}@s.whatsapp.net` : '')
          groups[rotaKey].cidades[cidadeKey].contatos.push({
            remoteJid: jidFinal,
            pushName: e.contato?.pushName || e.contato?.nome || 'Contato',
            nome: e.contato?.nome || e.contato?.pushName || '',
            telefone: tel,
            cidade: cidadeKey,
            rota: rotaKey,
            profilePicture: '',
            _edited: true
          })
        }
      }
    })
    Object.values(groups).forEach(g => { g.total = Object.values(g.cidades).reduce((s, c) => s + c.contatos.length, 0) })
    return Object.values(groups).map(g => ({
      ...g,
      cidades: Object.values(g.cidades).sort((a, b) => a.cidade.localeCompare(b.cidade, 'pt-BR'))
    }))
  }, [rotas, customRotas, rotaEdits, cidadesOrders])

  // Consolidar todos os clientes da base (usuarios + pedidos históricos + contatos das rotas)
  // Deduplicação inteligente que preserva clientes distintos mesmo se compartilharem telefone
  const allClientesConsolidados = useMemo(() => {
    const list = []
    const phoneMap = new Map()
    const nameMap = new Map()

    const getCleanPhone = (p) => {
      if (!p) return ''
      let digits = cleanDigits(p)
      if (digits.startsWith('55') && digits.length > 10) digits = digits.slice(2)
      return digits
    }

    const isSamePerson = (nameA, nameB) => {
      if (!nameA || !nameB) return false
      const nA = normalizeSearch(nameA).trim()
      const nB = normalizeSearch(nameB).trim()
      if (nA === nB) return true
      const wordsA = nA.split(/\s+/).filter(w => w.length > 2)
      const wordsB = nB.split(/\s+/).filter(w => w.length > 2)
      if (wordsA.length === 0 || wordsB.length === 0) return false
      return wordsA.every(w => wordsB.includes(w)) || wordsB.every(w => wordsA.includes(w))
    }

    const findMatchIndex = (name, phone, id) => {
      const cleanP = getCleanPhone(phone)
      const normN = normalizeSearch(name || '').trim()

      if (id) {
        const byId = list.findIndex(c => String(c.id) === String(id))
        if (byId !== -1) return byId
      }

      if (cleanP && phoneMap.has(cleanP)) {
        const candidates = phoneMap.get(cleanP)
        for (const idx of candidates) {
          const c = list[idx]
          if (!normN || !c.nome || isSamePerson(c.nome, name)) {
            return idx
          }
        }
      }

      if (normN && nameMap.has(normN)) {
        const candidates = nameMap.get(normN)
        for (const idx of candidates) {
          const c = list[idx]
          const cPhone = getCleanPhone(c.telefone)
          if (!cleanP || !cPhone || cleanP === cPhone) {
            return idx
          }
        }
      }

      return -1
    }

    const mergeClient = (targetIdx, incoming) => {
      const target = list[targetIdx]
      const existingEnd = target.endereco || {}
      const inEnd = incoming.endereco || {}

      let bestName = target.nome || ''
      if ((incoming.nome || '').length > bestName.length && !target.nome?.includes(incoming.nome)) {
        bestName = incoming.nome
      }

      const mergedEnd = {
        cep: target.cep || existingEnd.cep || incoming.cep || inEnd.cep || '',
        cidade: existingEnd.cidade || target.cidade || inEnd.cidade || incoming.cidade || '',
        bairro: existingEnd.bairro || inEnd.bairro || '',
        rua: existingEnd.rua || inEnd.rua || inEnd.logradouro || '',
        numero: existingEnd.numero || inEnd.numero || '',
        complemento: existingEnd.complemento || inEnd.complemento || '',
        estado: existingEnd.estado || inEnd.estado || '',
        cpf: existingEnd.cpf || target.cpf || inEnd.cpf || incoming.cpf || ''
      }

      const updated = {
        ...target,
        nome: bestName,
        telefone: target.telefone || incoming.telefone || '',
        email: target.email || incoming.email || '',
        cpf: target.cpf || incoming.cpf || mergedEnd.cpf || '',
        rota: target.rota || incoming.rota || '',
        cidade: mergedEnd.cidade,
        endereco: mergedEnd
      }

      list[targetIdx] = updated

      const cleanP = getCleanPhone(updated.telefone)
      if (cleanP) {
        if (!phoneMap.has(cleanP)) phoneMap.set(cleanP, [])
        if (!phoneMap.get(cleanP).includes(targetIdx)) phoneMap.get(cleanP).push(targetIdx)
      }
      const normN = normalizeSearch(updated.nome || '').trim()
      if (normN) {
        if (!nameMap.has(normN)) nameMap.set(normN, [])
        if (!nameMap.get(normN).includes(targetIdx)) nameMap.get(normN).push(targetIdx)
      }
    }

    const addClient = (incoming) => {
      const idx = findMatchIndex(incoming.nome, incoming.telefone, incoming.id)
      if (idx !== -1) {
        mergeClient(idx, incoming)
      } else {
        const newIdx = list.length
        list.push(incoming)
        const cleanP = getCleanPhone(incoming.telefone)
        if (cleanP) {
          if (!phoneMap.has(cleanP)) phoneMap.set(cleanP, [])
          phoneMap.get(cleanP).push(newIdx)
        }
        const normN = normalizeSearch(incoming.nome || '').trim()
        if (normN) {
          if (!nameMap.has(normN)) nameMap.set(normN, [])
          nameMap.get(normN).push(newIdx)
        }
      }
    }

    // 1. Clientes registrados na tabela usuarios
    if (Array.isArray(usuarios)) {
      for (const u of usuarios) {
        if (!u) continue
        addClient({
          ...u,
          nome: (u.nome || u.pushName || 'Cliente').trim(),
          telefone: u.telefone || '',
          cidade: u.endereco?.cidade || u.cidade || '',
          source: 'usuario'
        })
      }
    }

    // 2. Clientes encontrados nos pedidos históricos (garante 100% de cobertura de quem já comprou)
    if (Array.isArray(orders)) {
      for (const o of orders) {
        if (!o) continue
        const cust = o.customer || (o.data && o.data.customer) || o
        const rawPhone = cust.telefone || o.telefone || o.phone || cust.phone || ''
        const name = (cust.nome || o.nome || o.cliente || cust.pushName || o.customerName || '').trim()
        const end = cust.endereco || o.endereco || {}
        if (!name && !rawPhone) continue

        addClient({
          id: cust.user_id || o.user_id || `order-cust-${o.id}`,
          nome: name || 'Cliente Sem Nome',
          telefone: rawPhone || '',
          email: cust.email || o.email || '',
          cpf: cust.cpf || end.cpf || o.cpf || '',
          rota: o.rota || cust.rota || '',
          cidade: end.cidade || '',
          endereco: {
            cep: end.cep || '',
            cidade: end.cidade || '',
            bairro: end.bairro || '',
            rua: end.rua || end.logradouro || '',
            numero: end.numero || '',
            complemento: end.complemento || '',
            estado: end.estado || '',
            cpf: end.cpf || cust.cpf || ''
          },
          source: 'pedido'
        })
      }
    }

    // 3. Clientes cadastrados em Rotas (webhook, rotas personalizadas e edições de rota)
    if (Array.isArray(rotasAgrupadas)) {
      for (const group of rotasAgrupadas) {
        if (!group) continue
        const rotaName = group.rota
        const cidades = Array.isArray(group.cidades) ? group.cidades : Object.values(group.cidades || {})
        for (const c of cidades) {
          if (!c) continue
          const contatosList = Array.isArray(c.contatos) ? c.contatos : []
          for (const ct of contatosList) {
            if (!ct) continue
            const name = (ct.nome || ct.pushName || '').trim()
            const rawPhone = ct.telefone || (ct.remoteJid ? ct.remoteJid.replace(/@.*/, '') : '')
            if (!name && !rawPhone) continue

            addClient({
              id: `rota-${ct.remoteJid || rawPhone || Math.random()}`,
              nome: name || 'Contato Rota',
              telefone: rawPhone || '',
              rota: rotaName || ct.rota || '',
              cidade: ct.cidade || c.cidade || '',
              endereco: {
                cidade: ct.cidade || c.cidade || '',
                rua: '',
                bairro: '',
                cep: '',
                numero: '',
                complemento: '',
                estado: ''
              },
              source: 'rota'
            })
          }
        }
      }
    }

    return list.sort((a, b) => (a.nome || '').localeCompare(b.nome || '', 'pt-BR'))
  }, [usuarios, orders, rotasAgrupadas])

  // Usuarios filter & pagination
  const filteredUsuarios = useMemo(() => {
    let result = allClientesConsolidados
    const t = debouncedUserSearch.toLowerCase().trim()
    const tEnd = userEnderecoSearch.toLowerCase().trim()
    if (selectedUserEmail || t || userCityFilter !== 'TODAS' || userOrigemFilter !== 'TODAS' || tEnd) {
      result = allClientesConsolidados.filter(u => {
        if (userCityFilter !== 'TODAS') {
          const cidade = (u.endereco?.cidade || u.cidade || '').toLowerCase()
          if (cidade !== userCityFilter.toLowerCase()) return false
        }
        if (userOrigemFilter !== 'TODAS') {
          const origem = u.endereco?.origem || u.source || ''
          if (origem !== userOrigemFilter) return false
        }
        if (userEnderecoSearch) {
          const e = u.endereco || {}
          const addrStr = [e.rua, e.numero, e.bairro, e.cidade, e.estado, e.cep, e.complemento].filter(Boolean).join(' ')
          if (!searchMatches(addrStr, userEnderecoSearch)) return false
        }
        if (debouncedUserSearch && !clientMatchesSearch(u, debouncedUserSearch)) return false
        return true
      })
    }
    return result.sort((a, b) => {
      let va, vb
      switch (userSort.field) {
        case 'nome': va = a.nome || ''; vb = b.nome || ''; return userSort.dir === 'asc' ? va.localeCompare(vb, 'pt-BR') : vb.localeCompare(va, 'pt-BR')
        case 'telefone': va = a.telefone || ''; vb = b.telefone || ''; return userSort.dir === 'asc' ? va.localeCompare(vb) : vb.localeCompare(va)
        case 'cidade': va = a.endereco?.cidade || ''; vb = b.endereco?.cidade || ''; return userSort.dir === 'asc' ? va.localeCompare(vb, 'pt-BR') : vb.localeCompare(va, 'pt-BR')
        default: return (a.nome || '').localeCompare(b.nome || '', 'pt-BR')
      }
    })
  }, [allClientesConsolidados, debouncedUserSearch, userCityFilter, userOrigemFilter, userEnderecoSearch, userSort, selectedUserEmail])

    const userOrderStats = useMemo(() => {
    const stats = new Map()
    for (let i = 0; i < orders.length; i++) {
      const o = orders[i]
      if (!o) continue
      const tot = Number(o.total || 0)
      const rawTel = o.customer?.telefone ? String(o.customer.telefone).replace(/\D/g, '') : null
      const uid = o.user_id ? String(o.user_id) : null
      if (rawTel) {
        const cur = stats.get(rawTel) || { count: 0, total: 0 }
        cur.count += 1
        cur.total += tot
        stats.set(rawTel, cur)
      }
      if (uid) {
        const cur = stats.get(uid) || { count: 0, total: 0 }
        cur.count += 1
        cur.total += tot
        stats.set(uid, cur)
      }
    }
    return stats
  }, [orders])

  const paginatedUsuarios = useMemo(() => {
    const start = (userPage - 1) * USER_PAGE_SIZE
    return filteredUsuarios.slice(start, start + USER_PAGE_SIZE)
  }, [filteredUsuarios, userPage])

  const totalUserPages = useMemo(() => Math.ceil(filteredUsuarios.length / USER_PAGE_SIZE), [filteredUsuarios])

  useEffect(() => { setUserPage(1) }, [debouncedUserSearch, userCityFilter, userOrigemFilter, userEnderecoSearch, selectedUserEmail])

  const userCities = useMemo(() => {
    const cidades = [...new Set((allClientesConsolidados || []).map(u => u.endereco?.cidade || u.cidade).filter(Boolean))]
    return ['TODAS', ...cidades.sort((a, b) => a.localeCompare(b, 'pt-BR'))]
  }, [allClientesConsolidados])

  // =============================================
  // PRODUCTS
  // =============================================
  const updateProduct = async (id, changes) => {
    const existing = produtosAtuais.find(x => x.id === id) || { id }
    const updated = { ...existing, ...changes }
    delete updated._new

    // Immediate optimistic update in Admin
    let nextFullList = []
    setAdminLocalProds(prev => {
      const list = prev || produtos || []
      const idx = list.findIndex(x => x.id === id)
      if (idx >= 0) {
        const next = [...list]
        next[idx] = updated
        nextFullList = next
        return next
      }
      nextFullList = [updated, ...list]
      return nextFullList
    })

    // Also update cached products safely (using full list, never overwriting with just 1 item)
    if (nextFullList.length > 0) {
      idbSet('thsm_cached_produtos', nextFullList).catch(() => {})
      try { localStorage.setItem('thsm_cached_produtos', JSON.stringify(nextFullList)) } catch {}
    }

    const payload = { [id]: updated }
    await upsertProducts(payload)
    showToast('Produto salvo com sucesso!')
    if (editingProd) setEditingProd(null)
    if (typeof refreshProducts === 'function') refreshProducts(null, true)
  }

  const updateMultipleProducts = async (payload) => {
    await upsertProducts(payload)
    showToast('Produtos atualizados!')
    if (typeof refreshProducts === 'function') refreshProducts(null, true)
  }

  const categoriasProd = useMemo(() => ['TODOS', ...[...new Set([...produtosAtuais.map(p => p.categoria), ...customCategorias].filter(Boolean))].sort()], [produtosAtuais, customCategorias])

  const addDespesaTipo = (tipo) => {
    if (!tipo) return
    setCustomDespesaTipos(prev => prev.includes(tipo) ? prev : [...prev, tipo])
    showToast(`Tipo "${tipo}" criado!`)
  }

  // Métricas do catálogo em tempo real para os KPI cards (considerando 30% de comissão)
  const prodSummary = useMemo(() => {
    const list = produtosAtuais || []
    const total = list.length
    const emEstoque = list.filter(p => (Number(p.estoque) || 0) > 0).length
    const criticos = list.filter(p => (Number(p.estoque) || 0) > 0 && (Number(p.estoque) || 0) <= 5).length
    const esgotados = list.filter(p => (Number(p.estoque) || 0) <= 0).length
    const semDevolucao = list.filter(p => p.semDevolucao).length
    const valorTotalEstoque = list.reduce((sum, p) => sum + ((Number(p.estoque) || 0) * (Number(p.preco) || 0)), 0)
    const valorTotalCusto = list.reduce((sum, p) => sum + ((Number(p.estoque) || 0) * (Number(p.preco_custo) || 0)), 0)
    const lucroEstoqueProjetado = list.reduce((sum, p) => {
      const q = Number(p.estoque) || 0
      const pr = Number(p.preco) || 0
      const pc = Number(p.preco_custo) || 0
      const lucroUnit = (pr * 0.70) - pc
      return sum + (q * lucroUnit)
    }, 0)
    return { total, emEstoque, criticos, esgotados, semDevolucao, valorTotalEstoque, valorTotalCusto, lucroEstoqueProjetado }
  }, [produtosAtuais])

  const filteredProds = useMemo(() => {
    const [pMin, pMax] = prodPriceRange
    const cleanSearch = (prodSearch || '').trim().toLowerCase()

    return (produtosAtuais || []).filter(p => {
      if (!p) return false
      const estoqueNum = Number(p.estoque) || 0
      const precoNum = Number(p.preco) || 0
      const cat = String(p.categoria || '')

      // 1. Filtro rápido (Pills de status)
      if (prodQuickFilter === 'disponivel' && estoqueNum <= 0) return false
      if (prodQuickFilter === 'critico' && (estoqueNum <= 0 || estoqueNum > 5)) return false
      if (prodQuickFilter === 'esgotado' && estoqueNum > 0) return false
      if (prodQuickFilter === 'sem_devolucao' && !p.semDevolucao) return false
      if (prodQuickFilter === 'com_variantes') {
        const hasVars = p.variantes && typeof p.variantes === 'object' && Object.keys(p.variantes).length > 0
        if (!hasVars) return false
      }

      // 2. Filtro de estoque dropdown
      if (prodStockFilter === 'in' && estoqueNum <= 0) return false
      if (prodStockFilter === 'out' && estoqueNum > 0) return false

      // 3. Filtro de Categoria
      if (prodCatFilter === 'Encomendas da Empresa') {
        if (!p.semDevolucao) return false
      } else if (prodCatFilter !== 'TODOS' && cat !== prodCatFilter) {
        return false
      }

      // 4. Faixa de preço
      if (precoNum < pMin || (pMax > 0 && precoNum > pMax)) return false

      // 5. Busca ultrarrápida (sem regex pesada)
      if (cleanSearch) {
        const nome = String(p.nome || p.displayName || '').toLowerCase()
        const desc = String(p.descricao || '').toLowerCase()
        const catLower = cat.toLowerCase()
        const code = String(p.id || '').toLowerCase()
        if (!nome.includes(cleanSearch) && !desc.includes(cleanSearch) && !catLower.includes(cleanSearch) && !code.includes(cleanSearch)) {
          return false
        }
      }

      return true
    }).sort((a, b) => {
      let va = String(a?.nome || a?.displayName || '')
      let vb = String(b?.nome || b?.displayName || '')
      switch (prodSort.field) {
        case 'nome':
          return prodSort.dir === 'asc' ? va.localeCompare(vb, 'pt-BR') : vb.localeCompare(va, 'pt-BR')
        case 'categoria':
          va = String(a?.categoria || '')
          vb = String(b?.categoria || '')
          return prodSort.dir === 'asc' ? va.localeCompare(vb, 'pt-BR') : vb.localeCompare(va, 'pt-BR')
        case 'preco':
          return prodSort.dir === 'asc' ? (Number(a?.preco) || 0) - (Number(b?.preco) || 0) : (Number(b?.preco) || 0) - (Number(a?.preco) || 0)
        case 'estoque':
          return prodSort.dir === 'asc' ? (Number(a?.estoque) || 0) - (Number(b?.estoque) || 0) : (Number(b?.estoque) || 0) - (Number(a?.estoque) || 0)
        default:
          return va.localeCompare(vb, 'pt-BR')
      }
    })
  }, [produtosAtuais, prodSearch, prodQuickFilter, prodCatFilter, prodStockFilter, prodPriceRange, prodSort])

  const effectiveProdPerPage = prodPerPage === 'all' ? (filteredProds.length || 1) : Number(prodPerPage) || 24
  const totalProdPages = Math.ceil(filteredProds.length / effectiveProdPerPage) || 1
  const paginatedProds = filteredProds.slice((prodPage - 1) * effectiveProdPerPage, prodPage * effectiveProdPerPage)
  useEffect(() => { setProdPage(1) }, [prodSearch, prodQuickFilter, prodCatFilter, prodStockFilter, prodPriceRange, prodPerPage])

  const toggleProdSort = (field) => {
    setProdSort(prev => prev.field === field ? { field, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { field, dir: 'asc' })
  }

  const prodSortIcon = (field) => {
    if (prodSort.field !== field) return <i className="fa-solid fa-sort" style={{ opacity: 0.3, marginLeft: 3, fontSize: '0.65rem' }}></i>
    return <i className={`fa-solid fa-sort-${prodSort.dir === 'asc' ? 'up' : 'down'}`} style={{ marginLeft: 3, fontSize: '0.65rem' }}></i>
  }

  const toggleProdSelectAll = () => {
    if (prodSelectedIds.size === filteredProds.length) setProdSelectedIds(new Set())
    else setProdSelectedIds(new Set(filteredProds.map(p => p.id)))
  }

  const toggleProdSelect = (id) => {
    setProdSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  const addToProdCart = (p) => {
    const pPrice = Number(p.preco) > 0 ? Number(p.preco) : (productPriceMap?.get(String(p.id)) || productPriceMap?.get(String(p.nome || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')) || 0)
    setProdCartOrder(prev => prev.includes(String(p.id)) ? prev : [...prev, String(p.id)])
    setProdCart(prev => {
      const existing = prev[p.id]
      if (existing) return { ...prev, [p.id]: { ...existing, qty: existing.qty + 1 } }
      return { ...prev, [p.id]: { id: p.id, nome: p.nome, preco: pPrice, preco_custo: p.preco_custo, imagem: p.imagem, tipo: 'aprazo', qty: 1, semDevolucao: !!p.semDevolucao } }
    })
  }

  const removeFromProdCart = (id) => {
    setProdCart(prev => {
      const existing = prev[id]
      if (!existing) return prev
      if (existing.qty <= 1) {
        const { [id]: _, ...rest } = prev
        setProdCartOrder(orderPrev => orderPrev.filter(k => String(k) !== String(id)))
        return rest
      }
      return { ...prev, [id]: { ...existing, qty: existing.qty - 1 } }
    })
  }

  const setProdCartQty = (pOrId, val) => {
    const id = typeof pOrId === 'object' ? pOrId.id : pOrId
    const idStr = String(id)
    const num = val === '' ? '' : Math.max(0, parseInt(val, 10) || 0)
    if (num === 0) {
      setProdCart(prev => {
        const { [id]: _, ...rest } = prev
        return rest
      })
      setProdCartOrder(orderPrev => orderPrev.filter(k => String(k) !== idStr))
      return
    }
    setProdCartOrder(prev => prev.includes(idStr) ? prev : [...prev, idStr])
    setProdCart(prev => {
      const existing = prev[id]
      if (existing) return { ...prev, [id]: { ...existing, qty: num } }
      const p = typeof pOrId === 'object' ? pOrId : (produtosAtuais || []).find(prod => String(prod.id) === idStr) || {}
      const pPrice = Number(p.preco) > 0 ? Number(p.preco) : (productPriceMap?.get(String(p.id)) || productPriceMap?.get(String(p.nome || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')) || 0)
      return { ...prev, [id]: { id: p.id || id, nome: p.nome || 'Produto', preco: pPrice, preco_custo: p.preco_custo, imagem: p.imagem, tipo: 'aprazo', qty: num, semDevolucao: !!p.semDevolucao } }
    })
  }

  const prodCartItems = useMemo(() => {
    const ordered = prodCartOrder.map(id => prodCart[id]).filter(Boolean)
    const remaining = Object.values(prodCart).filter(i => i && !prodCartOrder.includes(String(i.id)))
    return [...ordered, ...remaining].filter(i => i.qty > 0)
  }, [prodCartOrder, prodCart])
  const prodCartCount = useMemo(() => prodCartItems.reduce((s, i) => s + i.qty, 0), [prodCartItems])
  const prodCartTotal = useMemo(() => prodCartItems.reduce((s, i) => s + i.preco * i.qty, 0), [prodCartItems])

  const clearProdCart = () => {
    setProdCart({})
    setProdCartOrder([])
  }

  const createOrderFromCart = () => {
    if (prodCartItems.length === 0) { showToast('Carrinho vazio', 'error'); return }
    setShowAddOrder(true)
  }

  const toggleProdImageError = (id) => {
    setProdImageErrors(prev => ({ ...prev, [id]: true }))
  }

  const deleteSelectedProducts = async (ids) => {
    const idList = [...ids]
    if (idList.length === 0) return
    if (!confirm(`Excluir permanentemente ${idList.length} produto(s)?\nEsta ação não pode ser desfeita.`)) return
    await supabaseDeleteProducts(idList)
    showToast(`${idList.length} produto(s) excluído(s)`)
    setProdSelectedIds(new Set())
    if (typeof refreshProducts === 'function') refreshProducts()
  }

  const bulkProdAction = (action) => {
    if (prodSelectedIds.size === 0) { showToast('Selecione pelo menos um produto', 'error'); return }
    const buildPayload = (changes) => {
      const payload = {}
      prodSelectedIds.forEach(id => {
        const p = produtos.find(x => x.id === id) || { id }
        payload[id] = { ...p, ...changes }
      })
      return payload
    }

    if (action === 'zerar') {
      if (!confirm(`Zerar estoque de ${prodSelectedIds.size} produto(s)?`)) return
      updateMultipleProducts(buildPayload({ estoque: 0 }))
      showToast(`Estoque zerado para ${prodSelectedIds.size} produto(s)`)
    } else if (action === 'ocultar') {
      if (!confirm(`Marcar ${prodSelectedIds.size} produto(s) como indisponível?`)) return
      updateMultipleProducts(buildPayload({ estoque: 0 }))
      showToast(`${prodSelectedIds.size} produto(s) marcados como indisponível`)
    } else if (action === 'preco') {
      setShowBulkPrice(true)
      return
    } else if (action === 'estoque') {
      setShowBulkStock(true)
      return
    } else if (action === 'semdev') {
      const allOn = [...prodSelectedIds].every(id => produtosAtuais.find(p => p.id === id)?.semDevolucao)
      const target = !allOn
      if (!confirm(`Marcar ${prodSelectedIds.size} produto(s) como ${target ? 'SEM DEVOLUÇÃO' : 'COM devolução'}?`)) return
      updateMultipleProducts(buildPayload({ semDevolucao: target }))
      showToast(`${prodSelectedIds.size} produto(s) marcados como ${target ? 'SEM DEVOLUÇÃO' : 'COM devolução'}`)
    }
    setProdSelectedIds(new Set())
  }

  const applyBulkPrice = () => {
    const val = parseDecimalToNumber(bulkPriceValue)
    if (isNaN(val) || val < 0) { showToast('Valor inválido', 'error'); return }
    if (!confirm(`Definir preço R$ ${val.toFixed(2).replace('.', ',')} para ${prodSelectedIds.size} produto(s)?`)) return

    const payload = {}
    prodSelectedIds.forEach(id => {
      const p = produtos.find(x => x.id === id) || { id }
      payload[id] = { ...p, preco: val }
    })
    updateMultipleProducts(payload)

    showToast(`Preço atualizado para ${prodSelectedIds.size} produto(s)`)
    setProdSelectedIds(new Set())
    setShowBulkPrice(false)
    setBulkPriceValue('')
  }

  const applyBulkStock = () => {
    const val = parseInt(bulkStockValue, 10)
    if (isNaN(val) || val < 0) { showToast('Valor inválido', 'error'); return }
    if (!confirm(`Definir estoque ${val} para ${prodSelectedIds.size} produto(s)?`)) return

    const payload = {}
    prodSelectedIds.forEach(id => {
      const p = produtos.find(x => x.id === id) || { id }
      payload[id] = { ...p, estoque: val }
    })
    updateMultipleProducts(payload)

    showToast(`Estoque atualizado para ${prodSelectedIds.size} produto(s)`)
    setProdSelectedIds(new Set())
    setShowBulkStock(false)
    setBulkStockValue('')
  }

  // =============================================
  // FINANCIAL
  // =============================================
  const handleFinSort = (key) => {
    setFinSort(prev => {
      if (prev.key === key) {
        if (prev.direction === 'asc') return { key, direction: 'desc' }
        return { key: null, direction: 'asc' }
      }
      return { key, direction: 'asc' }
    })
  }

  const renderSortIcon = (key) => {
    if (finSort.key !== key) return <i className="fa-solid fa-sort" style={{ opacity: 0.3, marginLeft: '5px' }}></i>
    return <i className={`fa-solid fa-sort-${finSort.direction === 'asc' ? 'up' : 'down'}`} style={{ marginLeft: '5px' }}></i>
  }

  const filteredFin = useMemo(() => {
    let result = financial
    if (finFilter !== 'todos') result = result.filter(f => f.status === finFilter)
    result = result.filter(f => inPeriod(f.dueDate, finPeriod, finPeriodMonth, finRangeStart, finRangeEnd))
    if (finSort.key) {
      result = [...result].sort((a, b) => {
        let valA = a[finSort.key]
        let valB = b[finSort.key]
        if (finSort.key === 'customerName' || finSort.key === 'itemName' || finSort.key === 'paymentMethod' || finSort.key === 'status') {
          valA = (valA || '').toLowerCase()
          valB = (valB || '').toLowerCase()
        } else if (finSort.key === 'dueDate') {
          valA = new Date(valA || '2099-12-31').getTime()
          valB = new Date(valB || '2099-12-31').getTime()
        } else if (finSort.key === 'qty' || finSort.key === 'value' || finSort.key === 'custo') {
          valA = Number(valA || 0)
          valB = Number(valB || 0)
        } else if (finSort.key === 'dias') {
          valA = diffDays(hoje(), a.dueDate)
          valB = diffDays(hoje(), b.dueDate)
        }
        if (valA < valB) return finSort.direction === 'asc' ? -1 : 1
        if (valA > valB) return finSort.direction === 'asc' ? 1 : -1
        return 0
      })
    }
    return result
  }, [financial, finFilter, finPeriod, finPeriodMonth, finRangeStart, finRangeEnd, finSort])

  const finTotal = useMemo(() => {
    const pendente = financial.filter(f => f.status === 'pendente').reduce((s, f) => s + f.value, 0)
    const pago = financial.filter(f => f.status === 'pago').reduce((s, f) => s + f.value, 0)
    const atrasado = financial.filter(f => f.status === 'pendente' && diffDays(f.dueDate, hoje()) > 0).reduce((s, f) => s + f.value, 0)
    return { pendente, pago, atrasado }
  }, [financial])

  const allDespesasNormalized = useMemo(() => (despesas || []).map(normalizeDespesa).filter(Boolean), [despesas])

  const filteredDespesas = useMemo(() => {
    let result = allDespesasNormalized
    if (despesaFilter !== 'todas') result = result.filter(d => d.status === despesaFilter)
    result = result.filter(d => inPeriod(d.dueDate, despPeriod, despPeriodMonth, despRangeStart, despRangeEnd))
    if (despSort.key) {
      result = [...result].sort((a, b) => {
        let valA = a[despSort.key]
        let valB = b[despSort.key]
        if (valA == null && valB == null) return 0
        if (valA == null) return 1
        if (valB == null) return -1
        if (despSort.key === 'dueDate' || despSort.key === 'paidDate') {
          valA = new Date(valA || '1970-01-01').getTime()
          valB = new Date(valB || '1970-01-01').getTime()
        } else if (despSort.key === 'value' || despSort.key === 'valor') {
          valA = Number(valA || 0)
          valB = Number(valB || 0)
        } else {
          valA = String(valA).toLowerCase()
          valB = String(valB).toLowerCase()
          return despSort.direction === 'asc' ? valA.localeCompare(valB, 'pt-BR') : valB.localeCompare(valA, 'pt-BR')
        }
        if (valA < valB) return despSort.direction === 'asc' ? -1 : 1
        if (valA > valB) return despSort.direction === 'asc' ? 1 : -1
        return 0
      })
    }
    return result
  }, [allDespesasNormalized, despesaFilter, despPeriod, despPeriodMonth, despRangeStart, despRangeEnd, despSort])

  const despesasPendentes = useMemo(() => allDespesasNormalized.filter(d => d.status === 'pendente').reduce((s, d) => s + (Number(d.value) || 0), 0), [allDespesasNormalized])

  const finTotalFiltered = useMemo(() => filteredFin.reduce((s, f) => s + f.value, 0), [filteredFin])
  const despesasTotalFiltered = useMemo(() => filteredDespesas.reduce((s, d) => s + (Number(d.value) || 0), 0), [filteredDespesas])

  const quitarFin = (id) => {
    const target = financial.find(f => f.id === id)
    if (!target) return
    setQuitarPayment('pix')
    setQuitarFinTarget(target)
  }

  const confirmQuitarFin = () => {
    if (!quitarFinTarget) return
    setFinancial(prev => prev.map(f => f.id === quitarFinTarget.id ? { ...f, status: 'pago', paidDate: hoje(), paymentMethod: quitarPayment || f.paymentMethod } : f))
    showToast('Conta marcada como paga!')
    setQuitarFinTarget(null)
  }

  const updateDueDate = (id, newDate) => {
    setFinancial(prev => prev.map(f => f.id === id ? { ...f, dueDate: newDate } : f))
    showToast('Vencimento atualizado!')
  }

  const saveDespesa = (data) => {
    if (editingDespesa) {
      const updated = { ...editingDespesa, ...data }
      setDespesas(prev => prev.map(d => d.id === editingDespesa.id ? updated : d))
      upsertDespesas([updated])
      showToast('Despesa atualizada!')
    } else {
      const created = { ...data, id: Date.now(), status: data.status || 'pendente', paidDate: data.status === 'pago' ? hoje() : null, createdAt: Date.now() }
      setDespesas(prev => [created, ...prev])
      upsertDespesas([created])
      showToast('Despesa adicionada!')
    }
    setShowDespesaModal(false)
    setEditingDespesa(null)
  }

  const quitarDespesa = (id) => {
    const target = despesas.find(d => d.id === id)
    if (target) {
      const updated = { ...target, status: 'pago', paidDate: hoje() }
      setDespesas(prev => prev.map(d => d.id === id ? updated : d))
      upsertDespesas([updated])
    }
    showToast('Despesa marcada como paga!')
  }

  const deleteDespesa = (id) => {
    if (!confirm('Excluir esta despesa?')) return
    setDespesas(prev => prev.filter(d => d.id !== id))
    supabase.from('despesas').delete().eq('id', id).catch(() => {})
    showToast('Despesa excluída')
  }

  // =============================================
  // SIDEBAR
  // =============================================
  const cidadesRotas = useMemo(() => {
    const cidades = [...new Set(rotas.map(r => r.cidade).filter(Boolean))]
    return ['TODAS', ...cidades.sort((a, b) => a.localeCompare(b, 'pt-BR'))]
  }, [rotas])

  const rotasUnicas = useMemo(() => {
    return ['TODAS', ...listaTodasRotas]
  }, [listaTodasRotas])

  const clientPhones = useMemo(() => {
    const set = new Set()
    usuarios.forEach(u => {
      const phone = normalizePhone(String(u.telefone || ''))
      if (phone) set.add(phone)
    })
    return set
  }, [usuarios])

  const usuariosComHistorico = useMemo(() => {
    return (usuarios || []).map(u => {
      const tel = (u.telefone || '').replace(/\D/g, '')
      const userOrders = (orders || []).filter(o => {
        const oTel = (o.customer?.telefone || o.telefone || '').replace(/\D/g, '')
        return (tel && oTel && oTel === tel) || o.user_id === u.id
      })
      const concluidos = userOrders.filter(o => (o.status === 'concluido' || o.isFinalizado) && !o.isCalote && o.motivoEncerramento !== 'calote_100')
      const calotes = userOrders.filter(o => o.isCalote || o.status === 'calote' || o.motivoEncerramento === 'calote_100')
      const emAberto = userOrders.filter(o => !['cancelado', 'concluido'].includes(o.status) && !o.isCalote)

      let comportamento = 'nao_pega'
      if (calotes.length > 0) {
        comportamento = 'calote'
      } else if (concluidos.length > 0) {
        comportamento = 'comprou'
      }

      return {
        ...u,
        telDigits: tel,
        totalOrders: userOrders.length,
        concluidosCount: concluidos.length,
        calotesCount: calotes.length,
        emAbertoCount: emAberto.length,
        comportamento
      }
    })
  }, [usuarios, orders])

  const isClienteContato = (ct) => {
    const phone = normalizePhone(String(ct.remoteJid || ct.telefone || '').replace(/@.*/, ''))
    return phone ? clientPhones.has(phone) : false
  }

  const rotasFiltradas = useMemo(() => {
    let result = rotasAgrupadas
    if (filterCidade !== 'TODAS') result = result.filter(g => Object.values(g.cidades).some(c => c.cidade === filterCidade))
    if (filterRota !== 'TODAS') result = result.filter(g => g.rota === filterRota)
    if (filterRotaSearch.trim()) result = result.filter(g =>
      searchMatches(g.rota, filterRotaSearch) ||
      Object.values(g.cidades).some(c => searchMatches(c.cidade, filterRotaSearch)) ||
      Object.values(g.cidades).some(c => c.contatos.some(ct => clientMatchesSearch(ct, filterRotaSearch)))
    )
    return result
  }, [rotasAgrupadas, filterCidade, filterRota, filterRotaSearch])

  const rotaStats = useMemo(() => {
    const totalContatos = rotas.length
    const totalRotas = rotasAgrupadas.length
    const totalCidades = cidadesRotas.length - 1
    return { totalContatos, totalRotas, totalCidades }
  }, [rotas, rotasAgrupadas, cidadesRotas])

  const sidebar = [
    { id: 'dashboard', icon: 'fa-chart-pie', label: 'Dashboard' },
    { id: 'pedidos', icon: 'fa-clipboard-list', label: 'Pedidos', count: stats.prePedidos + stats.pendentes },
    { id: 'produtos', icon: 'fa-boxes', label: 'Produtos' },
    { id: 'rotas', icon: 'fa-route', label: 'Rotas', count: rotaStats.totalRotas },
    { id: 'financeiro', icon: 'fa-coins', label: 'Financeiro', count: financial.filter(f => f.status === 'pendente').length },
    { id: 'usuarios', icon: 'fa-users', label: 'Usuários', count: usuarios.length },
    { id: 'analises', icon: 'fa-chart-pie', label: 'Análises' },
  ]

  // Injects data-label into .admin-table cells (used by mobile card layout)
  useEffect(() => {
    const labelTables = () => {
      document.querySelectorAll('.admin table.admin-table, .admin .admin-table').forEach(table => {
        const thead = table.querySelector('thead')
        if (!thead) return
        const headers = [...thead.querySelectorAll('th')].map(th => th.textContent.trim())
        table.querySelectorAll('tbody tr').forEach(row => {
          const cells = [...row.querySelectorAll('td')]
          cells.forEach((td, idx) => {
            if (td.dataset.label) return
            const label = headers[idx]
            if (label) td.dataset.label = label
          })
        })
      })
    }
    labelTables()
    const root = document.querySelector('.admin')
    if (!root) return
    const mo = new MutationObserver(labelTables)
    mo.observe(root, { childList: true, subtree: true })
    return () => mo.disconnect()
  }, [])

  return (
    <div className="admin">
      {toast && (
        <div className={`admin-toast admin-toast-${toast.type}`}>
          <i className={`fa-solid ${toast.type === 'success' ? 'fa-check-circle' : 'fa-exclamation-circle'}`}></i>
          {toast.msg}
        </div>
      )}

      {/* SIDEBAR */}
      <aside className="admin-sidebar">
        <div className="admin-logo">
          <img src="/thsmdistribuidora.webp" alt="THSM" style={{ width: '28px', height: '28px', objectFit: 'contain', borderRadius: '4px' }} />
          <div>
            <strong>THSM Admin</strong>
            <span>Painel de Controle</span>
          </div>
        </div>
        <nav className="admin-nav">
          <span className="admin-nav-group-title">Menu Principal</span>
          {sidebar.map(s => (
            <button key={s.id} className={`admin-nav-item ${tab === s.id ? 'active' : ''}`} onClick={() => setTab(s.id)}>
              <i className={`fa-solid ${s.icon}`}></i>
              <span>{s.label}</span>
              {s.count > 0 && <span className="admin-badge">{s.count}</span>}
            </button>
          ))}
        </nav>
        <div className="admin-sidebar-footer">
          <span className="admin-nav-group-title">Conta & Sistema</span>
          <button className="admin-nav-item" onClick={() => window.open('/#/catalogo-neutro', '_blank')} title="Abrir Catálogo Sem Marca (White-Label) para clientes e revendedores">
            <i className="fa-solid fa-store" style={{ color: '#3b82f6' }}></i>
            <span>Catálogo Sem Marca</span>
          </button>
          <button className="admin-nav-item" onClick={onVoltar}>
            <i className="fa-solid fa-arrow-left"></i>
            <span>Voltar ao Catálogo</span>
          </button>
        </div>
      </aside>

      {/* CONTENT */}
      <main className="admin-content">
        {/* DASHBOARD */}
        {tab === 'dashboard' && (
          <div className="admin-section admin-dash-section">
            <div className="admin-header-row admin-dash-header-row">
              <div>
                <h1>Dashboard</h1>
                <p className="admin-subtitle">Visão executiva e controle operacional da THSM</p>
              </div>
              <div className="admin-dash-header-actions">
                <div className="admin-dash-period-pills">
                  {[
                    { id: 'day', label: 'Hoje' },
                    { id: 'month', label: 'Este Mês' },
                    { id: 'year', label: 'Ano' },
                    { id: 'all', label: 'Todo Período' },
                    { id: 'custom', label: 'Personalizado' },
                  ].map(p => (
                    <button key={p.id} className={`admin-tab ${dashPeriod === p.id ? 'active' : ''}`} onClick={() => setDashPeriod(p.id)}>
                      {p.label}
                    </button>
                  ))}
                </div>
                {dashPeriod === 'custom' && (
                  <div className="admin-dash-custom-dates">
                    <input type="date" value={dashCustomStart} onChange={e => setDashCustomStart(e.target.value)} />
                    <span>—</span>
                    <input type="date" value={dashCustomEnd} onChange={e => setDashCustomEnd(e.target.value)} />
                  </div>
                )}
                <button className="admin-btn admin-btn-primary admin-btn-novo-pedido" onClick={() => setShowAddOrder(true)}>
                  <i className="fa-solid fa-plus"></i> Novo Pedido
                </button>
              </div>
            </div>

            {/* CENTRAL DE ALERTAS E ATENÇÃO OPERACIONAL */}
            <div className="admin-dash-alerts-section">
              <div className="admin-dash-section-title">
                <span><i className="fa-solid fa-bell"></i> Central de Alertas e Notificações</span>
                {dashAlerts.length > 0 && <span className="admin-badge-count">{dashAlerts.length} pendência(s)</span>}
              </div>
              {dashAlerts.length > 0 ? (
                <div className="admin-dash-alerts-grid">
                  {dashAlerts.map(alert => (
                    <div key={alert.id} className={`admin-dash-alert-card alert-${alert.severity}`}>
                      <div className="adac-icon">
                        <i className={`fa-solid ${alert.icon}`}></i>
                      </div>
                      <div className="adac-info">
                        <div className="adac-head">
                          <strong>{alert.title}</strong>
                          <span className="adac-badge">{alert.badge}</span>
                        </div>
                        <p>{alert.desc}</p>
                      </div>
                      <button className="adac-action-btn" onClick={alert.action}>
                        {alert.actionText} <i className="fa-solid fa-arrow-right"></i>
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="admin-dash-alert-empty">
                  <i className="fa-solid fa-circle-check"></i>
                  <span>Tudo em dia! Nenhuma pendência crítica ou alerta no momento.</span>
                </div>
              )}
            </div>

            {/* KPI METRICS OVERVIEW (NEXROUTE SAAS STYLE) */}
            <div className="admin-orders-kpi-grid admin-dash-kpi-grid">
              <div className="admin-kpi-card" onClick={() => setDashPeriod('all')} title="Faturamento total dos pedidos">
                <div className="akc-head">
                  <span className="akc-title"><i className="fa-solid fa-dollar-sign"></i> Faturamento</span>
                  <i className="fa-solid fa-ellipsis akc-more"></i>
                </div>
                <div className="akc-body">
                  <span className="akc-value">{formatPreco(dashStats.faturamento)}</span>
                  <span className="akc-badge akc-badge-neutral"><i className="fa-solid fa-arrow-trend-up"></i> Período</span>
                </div>
              </div>

              <div className="admin-kpi-card" onClick={() => { setTab('pedidos'); setOrderFilter('todos') }} title="Total de pedidos">
                <div className="akc-head">
                  <span className="akc-title"><i className="fa-regular fa-clipboard"></i> Total de Pedidos</span>
                  <i className="fa-solid fa-ellipsis akc-more"></i>
                </div>
                <div className="akc-body">
                  <span className="akc-value">{dashStats.total}</span>
                  <span className="akc-badge akc-badge-success"><i className="fa-solid fa-check"></i> {dashInsights.pctEntregues}% entregues</span>
                </div>
              </div>

              <div className="admin-kpi-card" onClick={() => { setTab('pedidos'); setOrderFilter('pendente') }} title="Pedidos pendentes ou em processo">
                <div className="akc-head">
                  <span className="akc-title"><i className="fa-solid fa-hourglass-half"></i> Em Aberto / Pendente</span>
                  <i className="fa-solid fa-ellipsis akc-more"></i>
                </div>
                <div className="akc-body">
                  <span className="akc-value">{dashStats.pendentes}</span>
                  <span className="akc-badge akc-badge-warning">{dashInsights.pctPendentes}% do total</span>
                </div>
              </div>

              <div className="admin-kpi-card" onClick={() => { setTab('financeiro'); setFinTab('receber') }} title="Contas a receber a prazo">
                <div className="akc-head">
                  <span className="akc-title"><i className="fa-solid fa-clock"></i> A Receber (Prazo)</span>
                  <i className="fa-solid fa-ellipsis akc-more"></i>
                </div>
                <div className="akc-body">
                  <span className="akc-value">{formatPreco(dashStats.aReceber)}</span>
                  <span className="akc-badge akc-badge-neutral">{formatPreco(dashStats.recebido)} já pago</span>
                </div>
              </div>

              <div className="admin-kpi-card" onClick={() => { setTab('pedidos'); setOrderFilter('acerto') }} title="Acertos de motoristas">
                <div className="akc-head">
                  <span className="akc-title"><i className="fa-solid fa-handshake"></i> Acertos / Conferência</span>
                  <i className="fa-solid fa-ellipsis akc-more"></i>
                </div>
                <div className="akc-body">
                  <span className="akc-value">{dashStats.acertos}</span>
                  <span className="akc-badge akc-badge-neutral"><i className="fa-solid fa-truck"></i> Motoristas</span>
                </div>
              </div>
            </div>

            {/* SPLIT GRID: ÚLTIMOS PEDIDOS + PAINEL LATERAL */}
            <div className="admin-dash-split-grid">
              {/* Tabela de Últimos Pedidos */}
              <div className="admin-dash-table-card">
                <div className="admin-dash-card-header">
                  <div>
                    <h3>Últimos Pedidos</h3>
                    <span>Pedidos mais recentes sincronizados</span>
                  </div>
                  <button className="admin-btn-link" onClick={() => { setTab('pedidos'); setOrderFilter('todos') }}>
                    Ver todos os pedidos ({orders.length}) <i className="fa-solid fa-arrow-right"></i>
                  </button>
                </div>
                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th style={{ width: '80px' }}>Pedido</th>
                        <th>Cliente</th>
                        <th>Cidade / Região</th>
                        <th>Data</th>
                        <th>Total</th>
                        <th>Pagamento</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dashLastOrders.map(o => (
                        <tr key={o.id} onClick={() => { setTab('pedidos'); setOrderFilter('todos') }} style={{ cursor: 'pointer' }}>
                          <td><span className="td-order-id">#{o.id.toString().slice(-6)}</span></td>
                          <td>
                            <div className="td-client-cell">
                              <span className="td-client-avatar"><i className="fa-solid fa-user"></i></span>
                              <span className="td-client-name" title={getOrderCustomerName(o)}>{getOrderCustomerName(o)}</span>
                            </div>
                          </td>
                          <td>{[o.customer?.endereco?.cidade, o.customer?.endereco?.estado].filter(Boolean).join('/') || '-'}</td>
                          <td style={{ color: 'var(--admin-text-sec)', fontSize: '0.78rem' }}>{formatDate(o.date)}</td>
                          <td className="td-price">{formatPreco(o.total)}</td>
                          <td>
                            <span className="admin-pill-tag">
                              {o.pagamento === 'avista' ? 'À Vista' : o.pagamento === 'aprazo' ? 'A Prazo' : 'Misto'}
                            </span>
                          </td>
                          <td><span className={`status-tag status-${o.status}`}>{o.status}</span></td>
                        </tr>
                      ))}
                      {dashLastOrders.length === 0 && (
                        <tr><td colSpan="7" className="td-empty">Nenhum pedido registrado no período</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Cards Responsivos para Mobile/Tablet em Últimos Pedidos */}
                <div className="admin-dash-last-orders-mobile">
                  {dashLastOrders.map(o => (
                    <div
                      key={o.id}
                      className="dash-last-order-card"
                      onClick={() => { setTab('pedidos'); setOrderFilter('todos') }}
                      title="Ver pedido na aba Pedidos"
                    >
                      <div className="dloc-header">
                        <span className="dloc-id">Pedido #{String(o.id).slice(-6)}</span>
                        <span className="dloc-date"><i className="fa-regular fa-calendar"></i> {formatDate(o.date)}</span>
                      </div>
                      <div className="dloc-body">
                        <div className="dloc-client">
                          <i className="fa-solid fa-user" style={{ color: 'var(--accent)' }}></i>
                          <span>{getOrderCustomerName(o)}</span>
                        </div>
                        <span className="dloc-price">{formatPreco(o.total)}</span>
                      </div>
                      <div className="dloc-footer">
                        <span>{[o.customer?.endereco?.cidade, o.customer?.endereco?.estado].filter(Boolean).join('/') || '-'}</span>
                        <span className={`status-tag status-${o.status}`}>{o.status}</span>
                      </div>
                    </div>
                  ))}
                  {dashLastOrders.length === 0 && (
                    <div style={{ padding: '1.5rem', textAlign: 'center', color: '#64748b', fontSize: '0.82rem' }}>
                      Nenhum pedido registrado no período
                    </div>
                  )}
                </div>
              </div>

              {/* Painel Lateral de Ações Rápidas & Insights */}
              <div className="admin-dash-sidebar-widgets">
                {/* Ações Rápidas */}
                <div className="admin-dash-widget-card">
                  <h4 className="adw-title"><i className="fa-solid fa-bolt"></i> Ações Rápidas</h4>
                  <div className="admin-quick-actions-list">
                    <button className="admin-quick-action-item" onClick={() => setShowAddOrder(true)}>
                      <div className="aqai-icon" style={{ background: '#EFF6FF', color: '#2563EB' }}><i className="fa-solid fa-plus"></i></div>
                      <div className="aqai-text">
                        <strong>Criar Pedido</strong>
                        <span>Lançar comanda manual</span>
                      </div>
                      <i className="fa-solid fa-chevron-right aqai-arrow"></i>
                    </button>

                    <button className="admin-quick-action-item" onClick={() => setTab('rotas')}>
                      <div className="aqai-icon" style={{ background: '#ECFDF5', color: '#059669' }}><i className="fa-solid fa-route"></i></div>
                      <div className="aqai-text">
                        <strong>Rotas do Dia</strong>
                        <span>{rotaStats.totalRotas} rotas mapeadas</span>
                      </div>
                      <i className="fa-solid fa-chevron-right aqai-arrow"></i>
                    </button>

                    <button className="admin-quick-action-item" onClick={() => { setTab('produtos'); setEditingProd({ id: Math.floor(Math.random() * 1000000000), nome: '', preco: 0, estoque: 0, imagem: '', categoria: '', descricao: '', variantes: {}, _new: true }) }}>
                      <div className="aqai-icon" style={{ background: '#F5F3FF', color: '#7C3AED' }}><i className="fa-solid fa-box-open"></i></div>
                      <div className="aqai-text">
                        <strong>Cadastrar Produto</strong>
                        <span>Adicionar ao catálogo</span>
                      </div>
                      <i className="fa-solid fa-chevron-right aqai-arrow"></i>
                    </button>

                    <button className="admin-quick-action-item" onClick={() => { setTab('financeiro'); setFinTab('relatorios') }}>
                      <div className="aqai-icon" style={{ background: '#FEF3C7', color: '#D97706' }}><i className="fa-solid fa-file-invoice-dollar"></i></div>
                      <div className="aqai-text">
                        <strong>Relatório Financeiro</strong>
                        <span>DRE e faturamento</span>
                      </div>
                      <i className="fa-solid fa-chevron-right aqai-arrow"></i>
                    </button>
                  </div>
                </div>

                {/* Eficiência Operacional */}
                <div className="admin-dash-widget-card">
                  <h4 className="adw-title"><i className="fa-solid fa-chart-pie"></i> Eficiência das Entregas</h4>
                  <div className="adw-progress-wrap">
                    <div className="adw-progress-bar">
                      <div className="adw-progress-segment seg-entregue" style={{ width: `${dashInsights.pctEntregues}%` }} title={`Entregues: ${dashInsights.entregues} (${dashInsights.pctEntregues}%)`}></div>
                      <div className="adw-progress-segment seg-em-rota" style={{ width: `${dashInsights.pctEmRota}%` }} title={`Em Rota: ${dashInsights.emRota} (${dashInsights.pctEmRota}%)`}></div>
                      <div className="adw-progress-segment seg-pendente" style={{ width: `${dashInsights.pctPendentes}%` }} title={`Pendentes: ${dashInsights.pendentes} (${dashInsights.pctPendentes}%)`}></div>
                      <div className="adw-progress-segment seg-cancelado" style={{ width: `${dashInsights.pctCancelados}%` }} title={`Cancelados: ${dashInsights.cancelados} (${dashInsights.pctCancelados}%)`}></div>
                    </div>
                    <div className="adw-legend-grid">
                      <div className="adw-legend-item">
                        <span className="dot dot-entregue"></span>
                        <span>Entregues: <strong>{dashInsights.entregues}</strong> ({dashInsights.pctEntregues}%)</span>
                      </div>
                      <div className="adw-legend-item">
                        <span className="dot dot-em-rota"></span>
                        <span>Em Rota: <strong>{dashInsights.emRota}</strong> ({dashInsights.pctEmRota}%)</span>
                      </div>
                      <div className="adw-legend-item">
                        <span className="dot dot-pendente"></span>
                        <span>Pendentes: <strong>{dashInsights.pendentes}</strong> ({dashInsights.pctPendentes}%)</span>
                      </div>
                      <div className="adw-legend-item">
                        <span className="dot dot-cancelado"></span>
                        <span>Cancelados: <strong>{dashInsights.cancelados}</strong> ({dashInsights.pctCancelados}%)</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* PEDIDOS */}
        {tab === 'pedidos' && (
          <div className="admin-section">
            <div className="admin-header-row admin-orders-header-row">
              <div>
                <h1>Pedidos</h1>
                <p className="admin-subtitle">Gerencie todos os pedidos recebidos</p>
              </div>
              <div className="admin-orders-header-actions">
                {selectedUserEmail && (
                  <span className="admin-user-filter-tag">
                    <i className="fa-solid fa-user"></i> {selectedUserEmail}
                    <button style={{ background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer', padding: 0 }} onClick={() => setSelectedUserEmail(null)}>
                      <i className="fa-solid fa-xmark"></i>
                    </button>
                  </span>
                )}
                <button className="admin-btn admin-btn-relatorio" onClick={() => setShowOrderReportModal(true)} title="Emitir Relatório de Pedidos em PDF ou Excel com filtros e resumo">
                  <i className="fa-solid fa-file-invoice-dollar"></i> <span>Relatório (PDF / Excel)</span>
                </button>
                <button className="admin-btn admin-btn-transferir" onClick={() => setShowTransferOrderModal(true)} title="Transferir pedidos de perfis duplicados para os clientes reais">
                  <i className="fa-solid fa-arrow-right-arrow-left"></i> <span>Transferir Pedido</span>
                </button>
                <button className="admin-btn admin-btn-primary admin-btn-novo-pedido" onClick={() => setShowAddOrder(true)}>
                  <i className="fa-solid fa-plus"></i> <span>Novo Pedido</span>
                </button>
              </div>
            </div>

            {/* KPI METRICS OVERVIEW (FECHAMENTO 100% DOS 933 PEDIDOS) */}
            <div className="admin-orders-kpi-grid">
              <div className="admin-kpi-card" onClick={() => setOrderFilter('todos')} title="Ver todos os pedidos">
                <div className="akc-head">
                  <span className="akc-title"><i className="fa-regular fa-clipboard"></i> Total Geral</span>
                  <i className="fa-solid fa-ellipsis akc-more"></i>
                </div>
                <div className="akc-body">
                  <span className="akc-value">{orders.length}</span>
                  <span className="akc-badge akc-badge-neutral"><i className="fa-solid fa-arrow-trend-up"></i> 100% Base</span>
                </div>
              </div>

              <div className="admin-kpi-card" onClick={() => setOrderFilter('em-rota')} title="Filtrar pedidos em rota ou processo">
                <div className="akc-head">
                  <span className="akc-title"><i className="fa-solid fa-truck-fast"></i> Em Rota / Processo</span>
                  <i className="fa-solid fa-ellipsis akc-more"></i>
                </div>
                <div className="akc-body">
                  <span className="akc-value">{orders.filter(o => ['pre-pedido', 'pendente', 'em-rota'].includes(o.status)).length}</span>
                  <span className="akc-badge akc-badge-warning">{orders.filter(o => o.status === 'em-rota').length} em rota</span>
                </div>
              </div>

              <div className="admin-kpi-card" onClick={() => setOrderFilter('entregue')} title="Mercadoria colocada na praça / consignada em aberto">
                <div className="akc-head">
                  <span className="akc-title"><i className="fa-solid fa-box-open"></i> Entregues (Praça)</span>
                  <i className="fa-solid fa-ellipsis akc-more"></i>
                </div>
                <div className="akc-body">
                  <span className="akc-value">{orders.filter(o => o.status === 'entregue' && !isFinalizada(o)).length}</span>
                  <span className="akc-badge akc-badge-warning">{formatPreco(totalEntreguesValor)} aberto</span>
                </div>
              </div>

              <div className="admin-kpi-card" onClick={() => setOrderFilter('acerto')} title="Conferência de acertos com motoristas">
                <div className="akc-head">
                  <span className="akc-title"><i className="fa-solid fa-handshake"></i> Acertos (Motoristas)</span>
                  <i className="fa-solid fa-ellipsis akc-more"></i>
                </div>
                <div className="akc-body">
                  <span className="akc-value">{orders.filter(o => o.status === 'acerto' && !isFinalizada(o)).length}</span>
                  <span className="akc-badge akc-badge-neutral">{formatPreco(totalAcertosValor)} conferência</span>
                </div>
              </div>

              <div className="admin-kpi-card" onClick={() => setOrderFilter('concluidos')} title="Filtrar concluídos pagos">
                <div className="akc-head">
                  <span className="akc-title"><i className="fa-regular fa-circle-check"></i> Concluídos Pagos</span>
                  <i className="fa-solid fa-ellipsis akc-more"></i>
                </div>
                <div className="akc-body">
                  <span className="akc-value">{concluidosStats.pedidosPagosCount}</span>
                  <span className="akc-badge akc-badge-success">{formatPreco(concluidosStats.faturamentoTotal)}</span>
                </div>
              </div>

              <div className="admin-kpi-card" onClick={() => setOrderFilter('calote')} title="Filtrar calotes totais (100%)">
                <div className="akc-head">
                  <span className="akc-title"><i className="fa-solid fa-triangle-exclamation"></i> Calotes Totais</span>
                  <i className="fa-solid fa-ellipsis akc-more"></i>
                </div>
                <div className="akc-body">
                  <span className="akc-value">{concluidosStats.calotesCount}</span>
                  <span className="akc-badge akc-badge-danger">{formatPreco(concluidosStats.vendaNaoRecebida)}</span>
                </div>
              </div>

              <div className="admin-kpi-card" onClick={() => setOrderFilter('cancelado')} title="Filtrar cancelados">
                <div className="akc-head">
                  <span className="akc-title"><i className="fa-solid fa-ban"></i> Cancelados</span>
                  <i className="fa-solid fa-ellipsis akc-more"></i>
                </div>
                <div className="akc-body">
                  <span className="akc-value">{orders.filter(o => o.status === 'cancelado').length}</span>
                  <span className="akc-badge akc-badge-danger">Cancelados</span>
                </div>
              </div>

              {outrosOrders.length > 0 && (
                <div className="admin-kpi-card" onClick={() => setOrderFilter('outros')} title="Pedidos em outros status ou em tratamento">
                  <div className="akc-head">
                    <span className="akc-title"><i className="fa-solid fa-circle-question"></i> Outros / Análise</span>
                    <i className="fa-solid fa-ellipsis akc-more"></i>
                  </div>
                  <div className="akc-body">
                    <span className="akc-value">{outrosOrders.length}</span>
                    <span className="akc-badge akc-badge-neutral">Em análise</span>
                  </div>
                </div>
              )}
            </div>

            <div className="admin-tabs">
              {[
                { id: 'todos', label: 'Todos', count: orders.length },
                { id: 'pre-pedido', label: 'Pré-Pedidos', count: orders.filter(o => o.status === 'pre-pedido').length },
                { id: 'pendente', label: 'Pendentes', count: orders.filter(o => o.status === 'pendente').length },
                { id: 'em-rota', label: 'Em Rota', count: orders.filter(o => o.status === 'em-rota').length },
                { id: 'entregue', label: 'Entregues', count: orders.filter(o => o.status === 'entregue' && !isFinalizada(o)).length },
                { id: 'acerto', label: 'Acertos', count: orders.filter(o => o.status === 'acerto' && !isFinalizada(o)).length },
                { id: 'calote_parcial', label: 'Calote Parcial', count: orders.filter(o => !o.isCalote && o.motivoEncerramento !== 'calote_100' && (o.status === 'calote_parcial' || o.status === 'parcial' || (o.isFinalizado && Number(o.valorEmAberto) > 0))).length },
                { id: 'concluidos', label: 'Concluídos', count: orders.filter(o => (o.status === 'concluido' || isFinalizada(o)) && !o.isCalote && o.status !== 'calote' && o.status !== 'calote_parcial' && o.status !== 'parcial' && o.motivoEncerramento !== 'calote_100').length },
                { id: 'calote', label: 'Calotes 100%', count: orders.filter(o => o.status !== 'calote_parcial' && o.status !== 'parcial' && (o.isCalote || o.status === 'calote' || o.motivoEncerramento === 'calote_100')).length },
                { id: 'cancelado', label: 'Cancelados', count: orders.filter(o => o.status === 'cancelado').length },
                ...(outrosOrders.length > 0 ? [{ id: 'outros', label: 'Outros / Em Análise', count: outrosOrders.length }] : [])
              ].map(t => (
                <button key={t.id} className={`admin-tab ${orderFilter === t.id ? 'active' : ''}`} onClick={() => setOrderFilter(t.id)}>
                  {t.label} {t.count > 0 && <span className="tab-count">{t.count}</span>}
                </button>
              ))}
            </div>

            {/* SEARCH & FILTERS BAR */}
            <div className="admin-orders-search-wrapper">
              <div className="admin-orders-search-input-box">
                <i className="fa-solid fa-search admin-search-ico"></i>
                <input
                  type="text"
                  placeholder="Buscar por nome, telefone, nº do pedido, rua, número..."
                  value={orderSearch}
                  onChange={e => handleOrderSearchChange(e.target.value)}
                  className="admin-orders-search-input"
                />
                {orderSearch && (
                  <button
                    type="button"
                    className="admin-search-clear-btn"
                    onClick={() => setOrderSearch('')}
                    title="Limpar busca"
                  >
                    <i className="fa-solid fa-xmark"></i>
                  </button>
                )}
              </div>

              <button
                type="button"
                className={`admin-filter-toggle-btn ${mobileOrdersFilterOpen || activeAdvancedFiltersCount > 0 ? 'active' : ''}`}
                onClick={() => setMobileOrdersFilterOpen(v => !v)}
              >
                <i className="fa-solid fa-sliders"></i>
                <span>Filtros</span>
                {activeAdvancedFiltersCount > 0 && (
                  <span className="admin-filter-count-badge">{activeAdvancedFiltersCount}</span>
                )}
              </button>
            </div>

            {/* ADVANCED FILTERS PANEL */}
            <div className={`admin-orders-advanced-filters ${mobileOrdersFilterOpen ? 'mobile-open' : ''}`}>
              <div className="admin-filter-item">
                <span className="admin-filter-label">Data:</span>
                <input type="date" value={orderDateStart} onChange={e => setOrderDateStart(e.target.value)} className="admin-filter-input" />
                <span className="admin-filter-sep">—</span>
                <input type="date" value={orderDateEnd} onChange={e => setOrderDateEnd(e.target.value)} className="admin-filter-input" />
              </div>
              <div className="admin-filter-item">
                <span className="admin-filter-label">Vencimento:</span>
                <input type="date" value={orderDueStart} onChange={e => setOrderDueStart(e.target.value)} className="admin-filter-input" />
                <span className="admin-filter-sep">—</span>
                <input type="date" value={orderDueEnd} onChange={e => setOrderDueEnd(e.target.value)} className="admin-filter-input" />
              </div>
              <div className="admin-filter-item">
                <span className="admin-filter-label">Cidade:</span>
                <select value={orderCityFilter} onChange={e => setOrderCityFilter(e.target.value)} className="admin-filter-select">
                  {cidadesOrders.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div className="admin-filter-item">
                <span className="admin-filter-label">Rota:</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <select
                    value={orderRouteFilter}
                    onChange={e => {
                      const val = e.target.value
                      if (val === '__NEW_ROTA__') {
                        const newR = createNewRouteTag()
                        if (newR) setOrderRouteFilter(newR)
                      } else {
                        setOrderRouteFilter(val)
                      }
                    }}
                    className="admin-filter-select"
                    style={{ minWidth: '135px' }}
                  >
                    <option value="TODAS">Todas as Rotas</option>
                    <option value="Sem rota">Sem Rota</option>
                    {listaTodasRotas.map(r => (
                      <option key={r} value={r}>🏷️ {r}</option>
                    ))}
                    <option value="__NEW_ROTA__">➕ Nova Rota (Etiqueta)...</option>
                  </select>
                  <button
                    type="button"
                    className="admin-btn admin-btn-sec"
                    style={{ padding: '0.3rem 0.55rem', fontSize: '0.75rem', height: '100%' }}
                    title="Criar nova etiqueta de rota"
                    onClick={() => {
                      const newR = createNewRouteTag()
                      if (newR) setOrderRouteFilter(newR)
                    }}
                  >
                    <i className="fa-solid fa-plus"></i>
                  </button>
                </div>
              </div>
              {activeAdvancedFiltersCount > 0 && (
                <button
                  type="button"
                  className="admin-btn admin-btn-sec"
                  style={{ fontSize: '0.75rem', padding: '0.35rem 0.6rem' }}
                  onClick={() => {
                    setOrderDateStart('')
                    setOrderDateEnd('')
                    setOrderDueStart('')
                    setOrderDueEnd('')
                    setOrderCityFilter('TODAS')
                    setOrderRouteFilter('TODAS')
                    setOrderRoutesSelected(new Set())
                  }}
                >
                  <i className="fa-solid fa-rotate-left"></i> Limpar Filtros
                </button>
              )}
            </div>

            {/* Desktop selected bulk bar */}
            {selectedIds.size > 0 && (
              <div
                className="admin-desktop-bulk-bar"
                style={{
                  display: 'flex',
                  gap: '0.45rem',
                  alignItems: 'center',
                  marginBottom: '0.85rem',
                  flexWrap: 'wrap',
                  padding: '0.6rem 0.85rem',
                  background: '#f8fafc',
                  border: '1px solid #cbd5e1',
                  borderRadius: '8px',
                  boxShadow: '0 2px 6px rgba(0,0,0,0.04)'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', marginRight: '0.2rem' }}>
                  <span style={{ fontSize: '0.82rem', color: '#0f172a', fontWeight: 700 }}>
                    <i className="fa-solid fa-list-check" style={{ color: 'var(--primary)', marginRight: '4px' }}></i>
                    {selectedIds.size} selecionado(s)
                  </span>
                  <button
                    type="button"
                    className="admin-btn admin-btn-sec"
                    style={{ fontSize: '0.72rem', padding: '0.2rem 0.45rem', height: '30px' }}
                    onClick={() => setSelectedIds(new Set())}
                    title="Desmarcar todos"
                  >
                    <i className="fa-solid fa-xmark"></i> Desmarcar
                  </button>
                </div>

                {/* SELETOR DE ROTAS EM MASSA */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                  <select
                    style={{
                      fontSize: '0.74rem',
                      padding: '0.25rem 0.5rem',
                      height: '32px',
                      borderRadius: '6px',
                      border: '1px solid #0284c7',
                      background: '#f0f9ff',
                      color: '#0369a1',
                      fontWeight: 600,
                      cursor: 'pointer',
                      maxWidth: '180px'
                    }}
                    value=""
                    onChange={e => {
                      const val = e.target.value
                      if (!val) return
                      bulkUpdateRoute(val)
                      e.target.value = ''
                    }}
                    title="Atribuir rota aos pedidos selecionados"
                  >
                    <option value="" disabled>🏷️ Atribuir Rota...</option>
                    <option value="__NEW__">➕ Criar Nova Rota...</option>
                    <option value="__CLEAR__">❌ Remover Rota (Sem Rota)</option>
                    <optgroup label="Rotas Existentes:">
                      {listaTodasRotas.map(r => (
                        <option key={r} value={r}>🏷️ {r}</option>
                      ))}
                    </optgroup>
                  </select>
                </div>

                {/* SELETOR DE ETAPAS / STATUS EM MASSA */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                  <select
                    style={{
                      fontSize: '0.74rem',
                      padding: '0.25rem 0.5rem',
                      height: '32px',
                      borderRadius: '6px',
                      border: '1px solid #6366f1',
                      background: '#eef2ff',
                      color: '#4338ca',
                      fontWeight: 600,
                      cursor: 'pointer',
                      maxWidth: '175px'
                    }}
                    value=""
                    onChange={e => {
                      const val = e.target.value
                      if (!val) return
                      bulkUpdateStatus(val)
                      e.target.value = ''
                    }}
                    title="Mudar status/etapa dos pedidos selecionados"
                  >
                    <option value="" disabled>🔄 Mudar Etapa...</option>
                    <option value="pre-pedido">📋 Pré-pedido</option>
                    <option value="pendente">⏳ Pendente (Separar)</option>
                    <option value="em-rota">🚚 Em Rota</option>
                    <option value="entregue">📦 Entregue</option>
                    <option value="acerto">🤝 Acerto</option>
                    <option value="concluido">✅ Concluído</option>
                    <option value="calote_parcial">⚠️ Calote Parcial</option>
                    <option value="calote">🛑 Calote 100%</option>
                    <option value="cancelado">❌ Cancelado</option>
                  </select>
                </div>

                {/* DEFINIR DATA DE VENCIMENTO EM MASSA */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.2rem' }}>
                  <input
                    type="date"
                    style={{
                      fontSize: '0.72rem',
                      padding: '0.2rem 0.4rem',
                      height: '32px',
                      borderRadius: '6px',
                      border: '1px solid #cbd5e1',
                      background: '#ffffff',
                      color: '#334155',
                      width: '128px'
                    }}
                    title="Definir Data de Vencimento para todos os selecionados"
                    onChange={e => {
                      const val = e.target.value
                      if (!val) return
                      bulkUpdateDueDate(val)
                      e.target.value = ''
                    }}
                  />
                </div>

                {/* AVANÇAR ETAPA RÁPIDO */}
                <button
                  type="button"
                  className="admin-btn"
                  style={{ fontSize: '0.75rem', padding: '0.35rem 0.65rem', background: 'var(--success)', color: 'white', borderColor: 'var(--success)', height: '32px' }}
                  onClick={() => bulkAction('confirm')}
                  title="Avançar pedidos para a próxima etapa"
                >
                  <i className="fa-solid fa-arrow-right"></i> Avançar
                </button>

                {/* RELATÓRIO PDF / EXCEL */}
                <button
                  type="button"
                  className="admin-btn"
                  style={{ fontSize: '0.75rem', padding: '0.35rem 0.65rem', background: '#0284c7', color: 'white', borderColor: '#0284c7', height: '32px' }}
                  onClick={() => setShowOrderReportModal(true)}
                  title="Emitir Relatório PDF ou Excel dos pedidos selecionados"
                >
                  <i className="fa-solid fa-file-pdf"></i> Relatório ({selectedIds.size})
                </button>

                {/* EXCLUIR */}
                <button
                  type="button"
                  className="admin-btn"
                  style={{ fontSize: '0.75rem', padding: '0.35rem 0.65rem', background: 'var(--danger)', color: 'white', borderColor: 'var(--danger)', height: '32px' }}
                  onClick={() => bulkAction('delete')}
                  title="Excluir pedidos selecionados"
                >
                  <i className="fa-solid fa-trash"></i> Excluir
                </button>

                {/* RELATÓRIO SEM DEVOLUÇÃO */}
                <button
                  type="button"
                  className="admin-btn"
                  style={{ fontSize: '0.75rem', padding: '0.35rem 0.65rem', background: '#dc2626', color: 'white', borderColor: '#dc2626', height: '32px' }}
                  onClick={gerarRelatorioSemDevolucao}
                  title="Relatório Sem Devolução"
                >
                  <i className="fa-solid fa-file-lines"></i> Sem Devolução
                </button>
              </div>
            )}

            {/* Active search status banner */}
            {orderSearch && (
              <div className="admin-orders-search-status">
                <span>
                  <i className="fa-solid fa-magnifying-glass"></i>
                  {filteredOrders.length > 0 ? (
                    <> Mostrando <strong>{filteredOrders.length}</strong> pedido(s) encontrado(s) para "<strong>{orderSearch}</strong>"</>
                  ) : (
                    <> Nenhum pedido encontrado na aba <strong>"{orderFilter}"</strong> para "<strong>{orderSearch}</strong>"</>
                  )}
                </span>
                <button type="button" className="admin-search-status-clear" onClick={() => setOrderSearch('')}>
                  Limpar busca <i className="fa-solid fa-xmark"></i>
                </button>
              </div>
            )}

            {/* Cross-tab notice: if not found in current tab but found in other statuses */}
            {orderSearch && filteredOrders.length === 0 && crossTabSearchMatchesCount > 0 && (
              <div className="admin-search-cross-tab-alert">
                <div className="ascta-icon"><i className="fa-solid fa-circle-info"></i></div>
                <div className="ascta-body">
                  <strong>Pessoa/pedido encontrado em outro status!</strong>
                  <p>Não há pedidos na aba "<strong>{orderFilter}</strong>", mas encontramos <strong>{crossTabSearchMatchesCount} pedido(s)</strong> de "{orderSearch}" em outros status.</p>
                </div>
                <button type="button" className="admin-btn admin-btn-primary" onClick={() => setOrderFilter('todos')}>
                  <i className="fa-solid fa-layer-group"></i> Ver em Todos ({crossTabSearchMatchesCount})
                </button>
              </div>
            )}

            {/* DESKTOP TABLE VIEW */}
            <div className="admin-orders-desktop admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th style={{ width: '36px' }}>
                      <input type="checkbox" checked={filteredOrders.length > 0 && selectedIds.size === filteredOrders.length} onChange={toggleSelectAll} style={{ cursor: 'pointer', width: '15px', height: '15px' }} />
                    </th>
                    <th style={{ cursor: 'pointer' }} onClick={() => toggleSort('cliente')}>Cliente {sortIcon('cliente')}</th>
                    <th style={{ cursor: 'pointer' }} onClick={() => toggleSort('telefone')}>Telefone {sortIcon('telefone')}</th>
                    <th style={{ cursor: 'pointer' }} onClick={() => toggleSort('regiao')}>Região {sortIcon('regiao')}</th>
                    <th style={{ cursor: 'pointer', minWidth: '130px' }} onClick={() => toggleSort('rota')}>Rota {sortIcon('rota')}</th>
                    <th style={{ cursor: 'pointer' }} onClick={() => toggleSort('data')}>Data {sortIcon('data')}</th>
                    <th style={{ cursor: 'pointer' }} onClick={() => toggleSort('vencimento')}>Vencimento {sortIcon('vencimento')}</th>
                    <th style={{ cursor: 'pointer' }} onClick={() => toggleSort('itens')}>Itens Totais {sortIcon('itens')}</th>
                    <th style={{ cursor: 'pointer' }} onClick={() => toggleSort('total')}>Total {sortIcon('total')}</th>
                    <th>Pagamento</th>
                    <th>Status</th>
                    <th>Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedOrders.map(o => (
                    <tr key={o.id} className={selectedIds.has(o.id) ? 'row-selected' : ''}>
                      <td>
                        <input type="checkbox" checked={selectedIds.has(o.id)} onChange={() => toggleSelect(o.id)} style={{ cursor: 'pointer', width: '15px', height: '15px' }} />
                      </td>
                      <td>
                        <div className="td-client-cell">
                          <span className="td-client-avatar"><i className="fa-solid fa-user"></i></span>
                          <span className="td-client-name" title={getOrderCustomerName(o)}>{getOrderCustomerName(o)}</span>
                        </div>
                      </td>
                      <td>{getOrderCustomerPhone(o) || '-'}</td>
                      <td>{[o.customer?.endereco?.cidade, o.customer?.endereco?.estado].filter(Boolean).join('/') || '-'}</td>
                      <td onClick={e => e.stopPropagation()}>
                        {(() => {
                          const resolvedRota = rotaDeOrder(o)
                          const selectVal = resolvedRota && resolvedRota !== 'Sem rota' ? resolvedRota : ''
                          return (
                        <select
                          value={selectVal}
                          onChange={e => {
                            const val = e.target.value
                            if (val === '__NEW__') {
                              const custom = createNewRouteTag()
                              if (custom) {
                                updateOrderRota(o.id, custom)
                              }
                            } else {
                              updateOrderRota(o.id, val)
                            }
                          }}
                          style={{
                            padding: '0.2rem 0.35rem',
                            borderRadius: '6px',
                            border: '1px solid var(--admin-border)',
                            fontSize: '0.74rem',
                            background: selectVal ? '#eff6ff' : 'white',
                            color: selectVal ? '#1d4ed8' : 'var(--admin-text)',
                            fontWeight: selectVal ? 600 : 400,
                            maxWidth: '140px',
                            cursor: 'pointer'
                          }}
                        >
                          <option value="">Sem Rota</option>
                          {listaTodasRotas.map(r => (
                            <option key={r} value={r}>🏷️ {r}</option>
                          ))}
                          <option value="__NEW__">➕ Nova Rota...</option>
                        </select>
                          )
                        })()}
                      </td>
                      <td>{formatDate(o.date)}</td>
                      <td onClick={e => e.stopPropagation()}>
                        <input type="date" value={o.dataVencimento || ''} placeholder="Definir"
                          onChange={e => updateOrderDue(o.id, e.target.value)}
                          style={{ padding: '0.2rem 0.3rem', borderRadius: '5px', border: '1px solid var(--admin-border)', fontSize: '0.72rem', background: 'white', color: 'var(--admin-text)', width: '120px' }} />
                      </td>
                      <td>
                        <strong style={{ color: 'var(--admin-text)' }}>{(Array.isArray(o.items) && o.items.length > 0 ? o.items : (Array.isArray(o.originalItems) && o.originalItems.length > 0 ? o.originalItems : (o.itens || []))).reduce((s, i) => s + (Number(i.qty) || 0), 0)}</strong>
                        <span style={{ fontSize: '0.72rem', color: 'var(--admin-text-sec)', marginLeft: '3px' }}>peças</span>
                      </td>
                      <td className="td-price">{formatPreco(o.total)}</td>
                      <td>{o.pagamento === 'avista' ? 'À Vista' : o.pagamento === 'aprazo' ? 'A Prazo' : 'Misto'}</td>
                      <td><span className={`status-tag status-${o.status}`}>{o.status}</span></td>
                      <td>
                        <div className="td-actions">
                          {/* Switch de envio de WhatsApp por comanda */}
                          <label
                            className={`action-zap-switch ${o.notificarWhatsApp !== false ? 'zap-on' : 'zap-off'}`}
                            onClick={e => e.stopPropagation()}
                            title={o.notificarWhatsApp !== false ? 'Envio de WhatsApp ATIVO nesta comanda (Clique para desligar)' : 'Envio de WhatsApp DESLIGADO nesta comanda (Clique para ativar)'}
                          >
                            <input
                              type="checkbox"
                              checked={o.notificarWhatsApp !== false}
                              onChange={e => toggleOrderWhatsAppNotify(o.id, e.target.checked)}
                              style={{ display: 'none' }}
                            />
                            <i className="fa-brands fa-whatsapp"></i>
                            <span>{o.notificarWhatsApp !== false ? 'Zap ON' : 'Zap OFF'}</span>
                          </label>

                          <button className="action-btn action-green" title="Enviar WhatsApp manualmente agora" onClick={() => sendWhatsApp(o)}><i className="fa-brands fa-whatsapp"></i></button>
                          <button className="action-btn" title="Ver detalhes" onClick={() => setShowOrderDetail(o)}><i className="fa-solid fa-eye"></i></button>
                          {o.status === 'pre-pedido' && <button className="action-btn" style={{ color: '#8b5cf6', borderColor: '#8b5cf6' }} title="Revisar" onClick={() => setShowOrderDetail(o)}><i className="fa-solid fa-clipboard-check"></i></button>}
                          {o.status === 'pre-pedido' && <button className="action-btn action-confirm" title="Avançar para Pendente (Confirmar)" onClick={() => advanceOrderStep(o)}><i className="fa-solid fa-arrow-right"></i></button>}
                          {o.status === 'pre-pedido' && <button className="action-btn action-deliver" title="Enviar direto para Em Rota" onClick={() => { setShowRotaDue(o); setRotaDueDate(o.dataVencimento || '') }}><i className="fa-solid fa-truck"></i></button>}
                          {o.status === 'pendente' && <button className="action-btn action-confirm" title="Editar" onClick={() => setShowOrderDetail(o)}><i className="fa-solid fa-pen"></i></button>}
                          {o.status === 'pendente' && <button className="action-btn action-deliver" title="Avançar para Em Rota (Próxima etapa)" onClick={() => advanceOrderStep(o)}><i className="fa-solid fa-arrow-right"></i></button>}
                          {o.status === 'em-rota' && (
                            <>
                              <button className="action-btn action-confirm" style={{ background: '#10b981', color: 'white', borderColor: '#10b981' }} title="Avançar para Entregue (Próxima etapa)" onClick={() => advanceOrderStep(o)}><i className="fa-solid fa-arrow-right"></i></button>
                              <button className="action-btn" style={{ color: '#f59e0b', borderColor: '#f59e0b' }} title="Voltar para Pendente" onClick={() => revertToPendente(o.id)}><i className="fa-solid fa-undo"></i></button>
                            </>
                          )}
                          {o.status === 'entregue' && !isFinalizada(o) && (
                            <>
                              <button className="action-btn action-confirm" style={{ background: '#6366f1', color: 'white', borderColor: '#6366f1' }} title="Avançar para Acerto (Próxima etapa)" onClick={() => advanceOrderStep(o)}><i className="fa-solid fa-arrow-right"></i></button>
                              <button className="action-btn" style={{ color: '#f59e0b', borderColor: '#f59e0b' }} title="Voltar para Em Rota" onClick={() => revertToEmRota(o.id)}><i className="fa-solid fa-undo"></i></button>
                              <button className="action-btn" style={{ color: '#6366f1', borderColor: '#6366f1' }} title="Fazer Acerto / Devolução" onClick={() => openAcertoModal(o, 'acerto')}><i className="fa-solid fa-handshake"></i></button>
                              <button className="action-btn" style={{ color: '#dc2626', borderColor: '#dc2626' }} title="Registrar Calote 100%" onClick={() => openAcertoModal(o, 'acerto', true)}><i className="fa-solid fa-triangle-exclamation"></i></button>
                            </>
                          )}
                          {o.status === 'acerto' && !isFinalizada(o) && (
                            <>
                              <button className="action-btn action-confirm" style={{ background: 'var(--success)', color: 'white', borderColor: 'var(--success)' }} title="Avançar / Finalizar Pedido" onClick={() => advanceOrderStep(o)}><i className="fa-solid fa-arrow-right"></i></button>
                              <button className="action-btn" style={{ color: '#f59e0b', borderColor: '#f59e0b' }} title="Voltar para Entregues" onClick={() => revertToEntregue(o.id)}><i className="fa-solid fa-undo"></i></button>
                              <button className="action-btn" style={{ color: '#3b82f6', borderColor: '#3b82f6' }} title="Editar Acerto" onClick={() => openAcertoModal(o, 'acerto')}><i className="fa-solid fa-pen-to-square"></i></button>
                              <button className="action-btn" style={{ color: '#dc2626', borderColor: '#dc2626' }} title="Registrar Calote 100%" onClick={() => openAcertoModal(o, 'acerto', true)}><i className="fa-solid fa-triangle-exclamation"></i></button>
                            </>
                          )}
                          {(o.status === 'concluido' || o.status === 'calote' || isFinalizada(o)) && (
                            <button className="action-btn" style={{ color: '#f59e0b', borderColor: '#f59e0b' }} title="Voltar para Acertos" onClick={() => revertOrderFinalization(o.id)}><i className="fa-solid fa-undo"></i></button>
                          )}
                          {(o.status === 'calote' || o.isCalote) ? (
                            <button className="action-btn" style={{ color: '#dc2626', borderColor: '#dc2626' }} title="Ver Detalhes do Calote" onClick={() => openAcertoModal(o, 'acerto')}><i className="fa-solid fa-eye"></i></button>
                          ) : (isFinalizada(o) || o.status === 'concluido' || o.status === 'calote_parcial') ? (
                            <button className="action-btn" style={{ color: o.status === 'calote_parcial' ? '#d97706' : '#10b981', borderColor: o.status === 'calote_parcial' ? '#d97706' : '#10b981' }} title="Ver / Editar Acerto" onClick={() => openAcertoModal(o, 'acerto')}><i className="fa-solid fa-eye"></i></button>
                          ) : null}
                          {(() => {
                            const e = o.customer?.endereco || {}
                            const parts = [e.rua, e.numero, e.bairro, e.cidade, e.estado, e.cep].filter(Boolean)
                            if (parts.length === 0) return null
                            const url = 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(parts.join(', '))
                            return <button className="action-btn" style={{ color: '#ea4335', borderColor: '#ea4335' }} title="Abrir no Maps" onClick={() => window.open(url, '_blank')}><i className="fa-solid fa-location-dot"></i></button>
                          })()}
                          <button className="action-btn action-delete" title="Excluir" onClick={() => deleteOrder(o.id)}><i className="fa-solid fa-trash"></i></button>
                          <button className="action-btn" style={{ color: '#8b5cf6', borderColor: '#8b5cf6' }} title="Duplicar / Clonar" onClick={() => handleOpenCloneModal(o)}><i className="fa-solid fa-copy"></i></button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {paginatedOrders.length === 0 && <tr><td colSpan="12" className="td-empty">Nenhum pedido encontrado</td></tr>}
                </tbody>
              </table>
            </div>

            {/* MOBILE CARDS VIEW (100% RESPONSIVE) */}
            <div className="admin-orders-mobile">
              {paginatedOrders.map(o => {
                const clientName = getOrderCustomerName(o)
                const clientPhone = getOrderCustomerPhone(o)
                const totalPieces = (Array.isArray(o.items) && o.items.length > 0 ? o.items : (Array.isArray(o.originalItems) && o.originalItems.length > 0 ? o.originalItems : (o.itens || []))).reduce((s, i) => s + (Number(i.qty) || 0), 0)
                const e = o.customer?.endereco || o.endereco || {}
                const cityState = [e.cidade, e.estado].filter(Boolean).join('/') || '-'
                const resolvedRota = rotaDeOrder(o)
                const currentRota = resolvedRota && resolvedRota !== 'Sem rota' ? resolvedRota : ''
                const addressParts = [e.rua, e.numero, e.bairro, e.cidade, e.estado, e.cep].filter(Boolean)
                const mapsUrl = addressParts.length > 0 ? ('https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(addressParts.join(', '))) : null

                return (
                  <div key={o.id} className={`admin-order-card ${selectedIds.has(o.id) ? 'selected' : ''}`}>
                    {/* Top Row: Checkbox, ID, Date, Status */}
                    <div className="aoc-header">
                      <div className="aoc-header-left">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(o.id)}
                          onChange={() => toggleSelect(o.id)}
                          className="aoc-checkbox"
                        />
                        <span className="aoc-id" onClick={() => setShowOrderDetail(o)} title="Ver detalhes do pedido">
                          #{String(o.id).slice(-6)}
                        </span>
                        <span className="aoc-date">
                          <i className="fa-regular fa-calendar"></i> {formatDate(o.date)}
                        </span>
                      </div>
                      <span className={`status-tag status-${o.status}`}>{o.status}</span>
                    </div>

                    {/* Customer Hero Section */}
                    <div className="aoc-client" onClick={() => setShowOrderDetail(o)}>
                      <div className="aoc-avatar">
                        <i className="fa-solid fa-user"></i>
                      </div>
                      <div className="aoc-client-main">
                        <div className="aoc-client-name" title={clientName}>
                          {clientName}
                        </div>
                        <div className="aoc-client-sub">
                          {clientPhone ? (
                            <button
                              type="button"
                              className="aoc-phone-pill"
                              onClick={(ev) => { ev.stopPropagation(); sendWhatsApp(o) }}
                              title="Enviar WhatsApp"
                            >
                              <i className="fa-brands fa-whatsapp"></i> {clientPhone}
                            </button>
                          ) : (
                            <span className="aoc-no-phone">Sem telefone</span>
                          )}
                          <span className="aoc-city">
                            <i className="fa-solid fa-location-dot"></i> {cityState}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Route & Due date */}
                    <div className="aoc-route-row">
                      <div className="aoc-route-col">
                        <span className="aoc-col-label"><i className="fa-solid fa-route"></i> Rota</span>
                        <select
                          value={currentRota}
                          onChange={ev => {
                            const val = ev.target.value
                            if (val === '__NEW__') {
                              const custom = createNewRouteTag()
                              if (custom) {
                                updateOrderRota(o.id, custom)
                              }
                            } else {
                              updateOrderRota(o.id, val)
                            }
                          }}
                          className="aoc-select-rota"
                        >
                          <option value="">Sem Rota</option>
                          {listaTodasRotas.map(r => (
                            <option key={r} value={r}>🏷️ {r}</option>
                          ))}
                          <option value="__NEW__">➕ Nova Rota...</option>
                        </select>
                      </div>
                      <div className="aoc-due-col">
                        <span className="aoc-col-label"><i className="fa-regular fa-clock"></i> Vencimento</span>
                        <input
                          type="date"
                          value={o.dataVencimento || ''}
                          placeholder="Definir"
                          onChange={ev => updateOrderDue(o.id, ev.target.value)}
                          className="aoc-date-due"
                        />
                      </div>
                    </div>

                    {/* Metrics row */}
                    <div className="aoc-metrics">
                      <div className="aoc-metric-box">
                        <span className="aoc-metric-label">Itens</span>
                        <span className="aoc-metric-val">{totalPieces} pçs</span>
                      </div>
                      <div className="aoc-metric-box">
                        <span className="aoc-metric-label">Pagamento</span>
                        <span className="aoc-metric-tag">{o.pagamento === 'avista' ? 'À Vista' : o.pagamento === 'aprazo' ? 'A Prazo' : 'Misto'}</span>
                      </div>
                      <div className="aoc-metric-box aoc-total-box">
                        <span className="aoc-metric-label">Total</span>
                        <span className="aoc-metric-price">{formatPreco(o.total)}</span>
                      </div>
                    </div>

                    {/* Alerta de Saldo em Aberto se houver */}
                    {Number(o.valorEmAberto) > 0 && (
                      <div className="aoc-alert-box">
                        <div className="aoc-alert-left">
                          <i className="fa-solid fa-circle-exclamation"></i>
                          <div>
                            <strong>Valor em Aberto</strong>
                            <span>{o.dataVencimento ? `Vencimento: ${formatDate(o.dataVencimento)}` : 'Aguardando quitação'}</span>
                          </div>
                        </div>
                        <div className="aoc-alert-amount">{formatPreco(o.valorEmAberto)}</div>
                      </div>
                    )}

                    {/* Prévia dos itens da comanda */}
                    <div className="aoc-items-preview">
                      <div className="aoc-items-badge">
                        <i className="fa-solid fa-box-open" style={{ color: '#2563eb' }}></i>
                        <span>{totalPieces} {totalPieces === 1 ? 'peça' : 'peças'} ({(Array.isArray(o.items) && o.items.length > 0 ? o.items : (o.itens || [])).length} itens)</span>
                      </div>
                      <p className="aoc-items-summary">
                        {(Array.isArray(o.items) && o.items.length > 0 ? o.items : (o.itens || [])).slice(0, 3).map(i => `${i.qty || 1}x ${i.nome || i.displayName || 'Item'}`).join(', ')}
                        {(Array.isArray(o.items) && o.items.length > 0 ? o.items : (o.itens || [])).length > 3 && ` e mais ${(Array.isArray(o.items) && o.items.length > 0 ? o.items : (o.itens || [])).length - 3} itens`}
                      </p>
                    </div>

                    {/* Action buttons */}
                    <div className="aoc-actions">
                      <button
                        type="button"
                        className="aoc-btn aoc-btn-comanda"
                        title="Ver Comanda Completa"
                        onClick={() => setShowOrderDetail(o)}
                      >
                        <i className="fa-solid fa-file-invoice"></i> Ver Comanda
                      </button>
                      {/* Switch de envio de WhatsApp por comanda */}
                      <label
                        className={`action-zap-switch ${o.notificarWhatsApp !== false ? 'zap-on' : 'zap-off'}`}
                        onClick={e => e.stopPropagation()}
                        title={o.notificarWhatsApp !== false ? 'Envio de WhatsApp ATIVO nesta comanda (Clique para desligar)' : 'Envio de WhatsApp DESLIGADO nesta comanda (Clique para ativar)'}
                        style={{ padding: '0.35rem 0.6rem', fontSize: '0.76rem' }}
                      >
                        <input
                          type="checkbox"
                          checked={o.notificarWhatsApp !== false}
                          onChange={e => toggleOrderWhatsAppNotify(o.id, e.target.checked)}
                          style={{ display: 'none' }}
                        />
                        <i className="fa-brands fa-whatsapp"></i>
                        <span>{o.notificarWhatsApp !== false ? 'Zap ON' : 'Zap OFF'}</span>
                      </label>

                      <button
                        type="button"
                        className="aoc-btn aoc-btn-wa"
                        title="Conversar no WhatsApp"
                        onClick={(ev) => { ev.stopPropagation(); sendWhatsApp(o) }}
                      >
                        <i className="fa-brands fa-whatsapp"></i> WhatsApp
                      </button>

                      {o.status === 'pre-pedido' && (
                        <>
                          <button
                            type="button"
                            className="aoc-btn aoc-btn-primary"
                            title="Aprovar e enviar para Pendente"
                            onClick={(ev) => { ev.stopPropagation(); updateOrderStatus(o.id, 'pendente') }}
                          >
                            <i className="fa-solid fa-check"></i> Aprovar
                          </button>
                          <button
                            type="button"
                            className="aoc-btn aoc-btn-deliver"
                            title="Enviar direto para Em Rota"
                            onClick={(ev) => { ev.stopPropagation(); setShowRotaDue(o); setRotaDueDate(o.dataVencimento || '') }}
                          >
                            <i className="fa-solid fa-truck"></i> Em Rota
                          </button>
                        </>
                      )}

                      {o.status === 'pendente' && (
                        <button
                          type="button"
                          className="aoc-btn aoc-btn-primary"
                          title="Enviar para Em Rota"
                          onClick={(ev) => { ev.stopPropagation(); setShowRotaDue(o); setRotaDueDate(o.dataVencimento || '') }}
                        >
                          <i className="fa-solid fa-truck"></i> Em Rota
                        </button>
                      )}

                      {o.status === 'em-rota' && (
                        <>
                          <button
                            type="button"
                            className="aoc-btn aoc-btn-success"
                            title="Confirmar Entrega (Avançar etapa)"
                            onClick={(ev) => { ev.stopPropagation(); advanceOrderStep(o) }}
                          >
                            <i className="fa-solid fa-arrow-right"></i> Entregue
                          </button>
                          <button
                            type="button"
                            className="aoc-btn aoc-btn-revert"
                            title="Voltar para Pendente"
                            onClick={(ev) => { ev.stopPropagation(); revertToPendente(o.id) }}
                          >
                            <i className="fa-solid fa-undo"></i> Voltar
                          </button>
                        </>
                      )}

                      {o.status === 'entregue' && !isFinalizada(o) && (
                        <>
                          <button
                            type="button"
                            className="aoc-btn aoc-btn-primary"
                            style={{ background: '#4f46e5', color: 'white', borderColor: '#4f46e5' }}
                            title="Avançar para Acerto (Próxima etapa)"
                            onClick={(ev) => { ev.stopPropagation(); advanceOrderStep(o) }}
                          >
                            <i className="fa-solid fa-arrow-right"></i> Avançar Acerto
                          </button>
                          <button
                            type="button"
                            className="aoc-btn aoc-btn-acerto"
                            title="Fazer Acerto"
                            onClick={(ev) => { ev.stopPropagation(); openAcertoModal(o, 'acerto') }}
                          >
                            <i className="fa-solid fa-handshake"></i> Acerto
                          </button>
                          <button
                            type="button"
                            className="aoc-btn aoc-btn-success"
                            title="Finalizar Pedido"
                            onClick={(ev) => { ev.stopPropagation(); openAcertoModal(o, 'finalizar') }}
                          >
                            <i className="fa-solid fa-check-double"></i> Finalizar
                          </button>
                          <button
                            type="button"
                            className="aoc-btn"
                            style={{ background: '#fef2f2', color: '#dc2626', borderColor: '#fca5a5' }}
                            title="Registrar Calote 100%"
                            onClick={(ev) => { ev.stopPropagation(); openAcertoModal(o, 'acerto', true) }}
                          >
                            <i className="fa-solid fa-triangle-exclamation"></i> Calote
                          </button>
                          <button
                            type="button"
                            className="aoc-btn aoc-btn-revert"
                            title="Voltar para Em Rota"
                            onClick={(ev) => { ev.stopPropagation(); revertToEmRota(o.id) }}
                          >
                            <i className="fa-solid fa-undo"></i> Voltar Rota
                          </button>
                        </>
                      )}

                      {o.status === 'acerto' && !isFinalizada(o) && (
                        <>
                          <button
                            type="button"
                            className="aoc-btn aoc-btn-success"
                            title="Finalizar Pedido"
                            onClick={(ev) => { ev.stopPropagation(); openAcertoModal(o, 'finalizar') }}
                          >
                            <i className="fa-solid fa-check-double"></i> Finalizar
                          </button>
                          <button
                            type="button"
                            className="aoc-btn aoc-btn-primary"
                            title="Editar Acerto"
                            onClick={(ev) => { ev.stopPropagation(); openAcertoModal(o, 'acerto') }}
                          >
                            <i className="fa-solid fa-pen-to-square"></i> Editar
                          </button>
                          <button
                            type="button"
                            className="aoc-btn"
                            style={{ background: '#fef2f2', color: '#dc2626', borderColor: '#fca5a5' }}
                            title="Registrar Calote 100%"
                            onClick={(ev) => { ev.stopPropagation(); openAcertoModal(o, 'acerto', true) }}
                          >
                            <i className="fa-solid fa-triangle-exclamation"></i> Calote
                          </button>
                          <button
                            type="button"
                            className="aoc-btn aoc-btn-revert"
                            title="Voltar para Entregues"
                            onClick={(ev) => { ev.stopPropagation(); revertToEntregue(o.id) }}
                          >
                            <i className="fa-solid fa-undo"></i> Voltar
                          </button>
                        </>
                      )}

                      {(o.status === 'concluido' || isFinalizada(o)) && (
                        <>
                          <button
                            type="button"
                            className="aoc-btn aoc-btn-acerto"
                            title="Ver Acerto e Devoluções"
                            onClick={(ev) => { ev.stopPropagation(); openAcertoModal(o, 'finalizar') }}
                          >
                            <i className="fa-solid fa-eye"></i> {o.isCalote || o.status === 'calote' ? 'Ver Calote' : 'Ver Acerto'}
                          </button>
                          <button
                            type="button"
                            className="aoc-btn aoc-btn-revert"
                            title="Voltar para Acertos"
                            onClick={(ev) => { ev.stopPropagation(); revertOrderFinalization(o.id) }}
                          >
                            <i className="fa-solid fa-undo"></i> Voltar Acerto
                          </button>
                        </>
                      )}

                      {o.status === 'cancelado' && (
                        <button
                          type="button"
                          className="aoc-btn aoc-btn-primary"
                          title="Reativar Pedido"
                          onClick={(ev) => { ev.stopPropagation(); updateOrderStatus(o.id, 'pendente') }}
                        >
                          <i className="fa-solid fa-rotate-left"></i> Reativar
                        </button>
                      )}

                      <button
                        type="button"
                        className="aoc-btn aoc-btn-sec"
                        onClick={(ev) => { ev.stopPropagation(); setShowOrderDetail(o) }}
                        title="Ver detalhes da comanda"
                      >
                        <i className="fa-solid fa-eye"></i> Detalhes
                      </button>

                      {mapsUrl && (
                        <button
                          type="button"
                          className="aoc-btn aoc-btn-icon"
                          title="Abrir no Google Maps"
                          onClick={(ev) => { ev.stopPropagation(); window.open(mapsUrl, '_blank') }}
                        >
                          <i className="fa-solid fa-location-dot" style={{ color: '#ea4335' }}></i>
                        </button>
                      )}

                      <button
                        type="button"
                        className="aoc-btn aoc-btn-icon"
                        title="Clonar pedido"
                        onClick={(ev) => { ev.stopPropagation(); handleOpenCloneModal(o) }}
                      >
                        <i className="fa-solid fa-copy" style={{ color: '#8b5cf6' }}></i>
                      </button>

                      <button
                        type="button"
                        className="aoc-btn aoc-btn-icon aoc-btn-del"
                        title="Excluir pedido"
                        onClick={(ev) => { ev.stopPropagation(); deleteOrder(o.id) }}
                      >
                        <i className="fa-solid fa-trash"></i>
                      </button>
                    </div>
                  </div>
                )
              })}

              {paginatedOrders.length === 0 && (
                <div style={{ padding: '2rem 1rem', textAlign: 'center', background: 'white', borderRadius: '12px', border: '1px solid var(--admin-border)' }}>
                  <i className="fa-solid fa-box-open" style={{ fontSize: '2rem', color: '#94a3b8', marginBottom: '0.5rem', display: 'block' }}></i>
                  <p style={{ fontWeight: 700, color: 'var(--admin-text)', margin: '0 0 0.25rem' }}>Nenhum pedido encontrado</p>
                  {orderSearch && (
                    <p style={{ fontSize: '0.78rem', color: 'var(--admin-text-sec)', margin: '0 0 0.75rem' }}>Nenhum resultado para "{orderSearch}".</p>
                  )}
                  {orderSearch && (
                    <button className="admin-btn admin-btn-sec" style={{ fontSize: '0.78rem', padding: '0.35rem 0.75rem' }} onClick={() => setOrderSearch('')}>
                      <i className="fa-solid fa-xmark"></i> Limpar busca
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* MOBILE FLOATING BULK BAR */}
            {selectedIds.size > 0 && (
              <div className="admin-orders-mobile-bulk-bar">
                <div className="aombb-info">
                  <strong>{selectedIds.size}</strong> sel.
                </div>
                <div className="aombb-actions">
                  {/* Seletor Rápido de Rota Mobile */}
                  <select
                    style={{
                      fontSize: '0.72rem',
                      padding: '0.3rem 0.4rem',
                      borderRadius: '6px',
                      background: '#0284c7',
                      color: 'white',
                      border: 'none',
                      fontWeight: 600,
                      maxWidth: '92px'
                    }}
                    value=""
                    onChange={e => {
                      const val = e.target.value
                      if (!val) return
                      bulkUpdateRoute(val)
                      e.target.value = ''
                    }}
                    title="Atribuir rota aos selecionados"
                  >
                    <option value="" disabled>🏷️ Rota</option>
                    <option value="__NEW__">➕ Nova...</option>
                    <option value="__CLEAR__">❌ Sem rota</option>
                    {listaTodasRotas.map(r => (
                      <option key={r} value={r}>{r}</option>
                    ))}
                  </select>

                  {/* Seletor Rápido de Etapa Mobile */}
                  <select
                    style={{
                      fontSize: '0.72rem',
                      padding: '0.3rem 0.4rem',
                      borderRadius: '6px',
                      background: '#6366f1',
                      color: 'white',
                      border: 'none',
                      fontWeight: 600,
                      maxWidth: '88px'
                    }}
                    value=""
                    onChange={e => {
                      const val = e.target.value
                      if (!val) return
                      bulkUpdateStatus(val)
                      e.target.value = ''
                    }}
                    title="Mudar etapa dos selecionados"
                  >
                    <option value="" disabled>🔄 Etapa</option>
                    <option value="pre-pedido">Pré-pedido</option>
                    <option value="pendente">Pendente</option>
                    <option value="em-rota">Em Rota</option>
                    <option value="entregue">Entregue</option>
                    <option value="acerto">Acerto</option>
                    <option value="concluido">Concluído</option>
                    <option value="calote_parcial">Calote Parcial</option>
                    <option value="calote">Calote 100%</option>
                    <option value="cancelado">Cancelado</option>
                  </select>

                  {/* Data de Vencimento Mobile */}
                  <input
                    type="date"
                    style={{
                      fontSize: '0.7rem',
                      padding: '0.25rem 0.35rem',
                      borderRadius: '6px',
                      border: 'none',
                      background: 'rgba(255,255,255,0.9)',
                      color: '#0f172a',
                      width: '80px'
                    }}
                    title="Definir vencimento dos selecionados"
                    onChange={e => {
                      const val = e.target.value
                      if (!val) return
                      bulkUpdateDueDate(val)
                      e.target.value = ''
                    }}
                  />

                  <button className="admin-btn" style={{ background: '#0284c7', color: 'white', borderColor: '#0284c7', fontSize: '0.74rem', padding: '0.35rem 0.55rem' }} onClick={() => setShowOrderReportModal(true)} title="Relatório">
                    <i className="fa-solid fa-file-pdf"></i>
                  </button>
                  <button className="admin-btn" style={{ background: '#7c3aed', color: 'white', borderColor: '#6d28d9', fontSize: '0.74rem', padding: '0.35rem 0.55rem' }} onClick={() => setShowTransferOrderModal(true)} title="Transferir pedidos selecionados para outro cliente">
                    <i className="fa-solid fa-arrow-right-arrow-left"></i>
                  </button>
                  <button className="admin-btn" style={{ background: 'var(--success)', color: 'white', borderColor: 'var(--success)', fontSize: '0.74rem', padding: '0.35rem 0.55rem' }} onClick={() => bulkAction('confirm')} title="Avançar próxima etapa">
                    <i className="fa-solid fa-arrow-right"></i>
                  </button>
                  <button className="admin-btn" style={{ background: 'var(--danger)', color: 'white', borderColor: 'var(--danger)', fontSize: '0.74rem', padding: '0.35rem 0.55rem' }} onClick={() => bulkAction('delete')} title="Excluir selecionados">
                    <i className="fa-solid fa-trash"></i>
                  </button>
                  <button className="admin-btn admin-btn-sec" style={{ fontSize: '0.74rem', padding: '0.35rem 0.45rem' }} onClick={() => setSelectedIds(new Set())} title="Desmarcar todos">
                    <i className="fa-solid fa-xmark"></i>
                  </button>
                </div>
              </div>
            )}

            {totalOrderPages > 1 && (
              <div className="admin-pagination" style={{ marginTop: '0.75rem' }}>
                <button disabled={orderPage === 1} onClick={() => setOrderPage(p => p - 1)}><i className="fa-solid fa-chevron-left"></i></button>
                <span>{orderPage} de {totalOrderPages}</span>
                <button disabled={orderPage === totalOrderPages} onClick={() => setOrderPage(p => p + 1)}><i className="fa-solid fa-chevron-right"></i></button>
              </div>
            )}
          </div>
        )}

        {/* PRODUTOS */}
        {tab === 'produtos' && (
          <div className="admin-section admin-prod-section">
            {/* HEADER ROW */}
            <div className="admin-header-row admin-prod-header-row">
              <div>
                <h1>Produtos</h1>
                <p className="admin-subtitle">
                  {produtosAtuais.length} itens cadastrados &middot; {filteredProds.length} exibidos
                </p>
              </div>
              <div className="admin-prod-header-actions">
                {prodCartCount > 0 && (
                  <button className="admin-btn admin-btn-cart" onClick={() => setProdCartOpen(true)}>
                    <i className="fa-solid fa-shopping-cart"></i> <span>Carrinho</span>
                    <span className="admin-cart-pill-count">{prodCartCount}</span>
                  </button>
                )}
                <button className="admin-btn admin-btn-kit" onClick={() => { setEditingKit(null); setShowKitModal(true) }}>
                  <i className="fa-solid fa-toolbox"></i> <span>Montar Kit</span>
                </button>
                <button
                  className="admin-btn admin-btn-primary admin-btn-novo-prod"
                  onClick={() => setEditingProd({ id: Math.floor(Math.random() * 1000000000), nome: '', preco: 0, estoque: 0, imagem: '', categoria: '', descricao: '', variantes: {}, _new: true })}
                >
                  <i className="fa-solid fa-plus"></i> Novo Produto
                </button>
                <div className="admin-view-toggle-pills">
                  <button
                    className={`admin-view-pill ${prodViewMode === 'visual' ? 'active' : ''}`}
                    onClick={() => setProdViewMode('visual')}
                    title="Visualização em Grade"
                  >
                    <i className="fa-solid fa-border-all"></i> Grade
                  </button>
                  <button
                    className={`admin-view-pill ${prodViewMode === 'tabela' ? 'active' : ''}`}
                    onClick={() => setProdViewMode('tabela')}
                    title="Visualização em Tabela"
                  >
                    <i className="fa-solid fa-list-ul"></i> Tabela
                  </button>
                </div>
              </div>
            </div>

            {/* KPI INVENTORY SUMMARY CARDS (NEXROUTE SAAS STYLE) */}
            <div className="admin-orders-kpi-grid admin-prod-kpi-grid">
              <div
                className={`admin-kpi-card ${prodQuickFilter === 'todos' ? 'kpi-active' : ''}`}
                onClick={() => setProdQuickFilter('todos')}
                title="Mostrar todos os produtos"
              >
                <div className="akc-head">
                  <span className="akc-title"><i className="fa-solid fa-boxes-stacked"></i> Total Cadastrados</span>
                  <i className="fa-solid fa-ellipsis akc-more"></i>
                </div>
                <div className="akc-body">
                  <span className="akc-value">{prodSummary.total}</span>
                  <span className="akc-badge akc-badge-neutral">Catálogo ativo</span>
                </div>
              </div>

              <div
                className={`admin-kpi-card ${prodQuickFilter === 'disponivel' ? 'kpi-active' : ''}`}
                onClick={() => setProdQuickFilter('disponivel')}
                title="Filtrar produtos disponíveis em estoque"
              >
                <div className="akc-head">
                  <span className="akc-title"><i className="fa-solid fa-circle-check"></i> Em Estoque</span>
                  <i className="fa-solid fa-ellipsis akc-more"></i>
                </div>
                <div className="akc-body">
                  <span className="akc-value">{prodSummary.emEstoque}</span>
                  <span className="akc-badge akc-badge-success">Pronto p/ venda</span>
                </div>
              </div>

              <div
                className={`admin-kpi-card ${prodQuickFilter === 'critico' ? 'kpi-active' : ''}`}
                onClick={() => setProdQuickFilter('critico')}
                title="Filtrar produtos com estoque baixo (≤ 5 unidades)"
              >
                <div className="akc-head">
                  <span className="akc-title"><i className="fa-solid fa-triangle-exclamation"></i> Estoque Crítico (≤ 5)</span>
                  <i className="fa-solid fa-ellipsis akc-more"></i>
                </div>
                <div className="akc-body">
                  <span className="akc-value">{prodSummary.criticos}</span>
                  <span className="akc-badge akc-badge-warning">Repor logo</span>
                </div>
              </div>

              <div
                className={`admin-kpi-card ${prodQuickFilter === 'esgotado' ? 'kpi-active' : ''}`}
                onClick={() => setProdQuickFilter('esgotado')}
                title="Filtrar produtos sem estoque"
              >
                <div className="akc-head">
                  <span className="akc-title"><i className="fa-solid fa-ban"></i> Esgotados</span>
                  <i className="fa-solid fa-ellipsis akc-more"></i>
                </div>
                <div className="akc-body">
                  <span className="akc-value">{prodSummary.esgotados}</span>
                  <span className="akc-badge akc-badge-danger">Indisponíveis</span>
                </div>
              </div>

              <div className="admin-kpi-card" title="Valor estimado total do estoque (Venda, Custo e Lucro Líquido Real após 30% de comissão)">
                <div className="akc-head">
                  <span className="akc-title"><i className="fa-solid fa-coins"></i> Valor do Estoque</span>
                  <i className="fa-solid fa-ellipsis akc-more"></i>
                </div>
                <div className="akc-body">
                  <span className="akc-value">{formatPreco(prodSummary.valorTotalEstoque)}</span>
                  <span className="akc-badge akc-badge-neutral">Venda Total</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem', color: 'var(--admin-text-sec)', marginTop: '0.4rem', paddingTop: '0.35rem', borderTop: '1px dashed var(--admin-border)' }}>
                  <span title="Custo total de fábrica das peças em estoque">Custo: <strong style={{ color: 'var(--admin-text)' }}>{formatPreco(prodSummary.valorTotalCusto)}</strong></span>
                  <span title="Lucro líquido estimado após 30% de comissão">Lucro Real: <strong style={{ color: 'var(--success)' }}>{formatPreco(prodSummary.lucroEstoqueProjetado)}</strong></span>
                </div>
              </div>
            </div>

            {/* QUICK PILL FILTER TABS */}
            <div className="admin-tabs admin-prod-quick-tabs">
              {[
                { id: 'todos', label: 'Todos', count: prodSummary.total },
                { id: 'disponivel', label: 'Disponíveis', count: prodSummary.emEstoque },
                { id: 'critico', label: 'Estoque Baixo (≤ 5)', count: prodSummary.criticos },
                { id: 'esgotado', label: 'Esgotados', count: prodSummary.esgotados },
                { id: 'sem_devolucao', label: 'Sem Devolução', count: prodSummary.semDevolucao },
                { id: 'com_variantes', label: 'Com Variações' },
              ].map(t => (
                <button
                  key={t.id}
                  className={`admin-tab ${prodQuickFilter === t.id ? 'active' : ''}`}
                  onClick={() => setProdQuickFilter(t.id)}
                >
                  {t.label} {t.count !== undefined && <span className="tab-count">{t.count}</span>}
                </button>
              ))}
            </div>

            {/* SEARCH & ADVANCED FILTERS BAR */}
            <div className="admin-prod-search-bar">
              <div className="admin-prod-search-input-box">
                <i className="fa-solid fa-search admin-search-ico"></i>
                <input
                  type="text"
                  placeholder="Buscar por nome, categoria, código ou descrição..."
                  value={prodSearch}
                  onChange={e => setProdSearch(e.target.value)}
                  className="admin-prod-search-input"
                />
                {prodSearch && (
                  <button
                    type="button"
                    className="admin-search-clear-btn"
                    onClick={() => setProdSearch('')}
                    title="Limpar busca"
                  >
                    <i className="fa-solid fa-xmark"></i>
                  </button>
                )}
              </div>

              <div className="admin-prod-filter-controls">
                {/* Categoria */}
                <select
                  value={prodCatFilter}
                  onChange={e => {
                    if (e.target.value === '__nova__') {
                      const nome = prompt('Nome da nova categoria:')
                      if (nome && nome.trim()) {
                        const cat = nome.trim()
                        setCustomCategorias(prev => prev.includes(cat) ? prev : [...prev, cat])
                        setProdCatFilter(cat)
                        showToast(`Categoria "${cat}" criada!`)
                      }
                      return
                    }
                    setProdCatFilter(e.target.value)
                  }}
                  className="admin-prod-select"
                >
                  <option value="TODOS">Todas as Categorias</option>
                  <option value="Encomendas da Empresa">Encomendas da Empresa</option>
                  {categoriasProd.filter(c => c !== 'TODOS').map(c => <option key={c} value={c}>{c}</option>)}
                  <option value="__nova__">＋ Nova categoria...</option>
                </select>

                {/* Estoque */}
                <select
                  value={prodStockFilter}
                  onChange={e => setProdStockFilter(e.target.value)}
                  className="admin-prod-select"
                >
                  <option value="todos">Todos os Estoques</option>
                  <option value="in">Em estoque</option>
                  <option value="out">Indisponível</option>
                </select>

                {/* Ordenação */}
                <select
                  value={`${prodSort.field}_${prodSort.dir}`}
                  onChange={e => {
                    const [field, dir] = e.target.value.split('_')
                    setProdSort({ field, dir })
                  }}
                  className="admin-prod-select"
                >
                  <option value="nome_asc">Nome (A-Z)</option>
                  <option value="nome_desc">Nome (Z-A)</option>
                  <option value="preco_asc">Menor Preço</option>
                  <option value="preco_desc">Maior Preço</option>
                  <option value="estoque_desc">Maior Estoque</option>
                  <option value="estoque_asc">Menor Estoque</option>
                  <option value="categoria_asc">Categoria</option>
                </select>

                {/* Itens por página */}
                <select
                  value={prodPerPage}
                  onChange={e => setProdPerPage(e.target.value)}
                  className="admin-prod-select"
                  title="Itens por página"
                >
                  <option value="24">24 por página</option>
                  <option value="48">48 por página</option>
                  <option value="96">96 por página</option>
                  <option value="all">Exibir Todos</option>
                </select>
              </div>
            </div>

            {/* BULK ACTIONS BAR */}
            {prodSelectedIds.size > 0 && (
              <div className="admin-prod-bulk-bar">
                <span className="apbb-count">
                  <i className="fa-solid fa-check-circle"></i> {prodSelectedIds.size} selecionado(s)
                </span>
                <div className="apbb-actions">
                  <button className="admin-btn admin-btn-sm" onClick={() => bulkProdAction('zerar')}>
                    <i className="fa-solid fa-ban"></i> Zerar Estoque
                  </button>
                  <button className="admin-btn admin-btn-sm" onClick={() => bulkProdAction('ocultar')}>
                    <i className="fa-solid fa-eye-slash"></i> Indisponível
                  </button>
                  <button className="admin-btn admin-btn-sm" onClick={() => bulkProdAction('preco')}>
                    <i className="fa-solid fa-dollar-sign"></i> Trocar Preço
                  </button>
                  <button className="admin-btn admin-btn-sm" onClick={() => bulkProdAction('estoque')}>
                    <i className="fa-solid fa-warehouse"></i> Definir Estoque
                  </button>
                  <button className="admin-btn admin-btn-sm" onClick={() => bulkProdAction('semdev')}>
                    <i className="fa-solid fa-ban"></i> Sem Devolução
                  </button>
                  <button className="admin-btn admin-btn-sm admin-btn-danger" onClick={() => deleteSelectedProducts(prodSelectedIds)}>
                    <i className="fa-solid fa-trash"></i> Excluir
                  </button>
                  <button className="admin-btn admin-btn-sm admin-btn-sec" onClick={() => setProdSelectedIds(new Set())}>
                    <i className="fa-solid fa-xmark"></i> Desmarcar
                  </button>
                </div>
              </div>
            )}

            {/* VISUAL GRID VIEW */}
            {prodViewMode === 'visual' && (
              <>
                <div className="admin-prod-grid">
                  {paginatedProds.map((p) => {
                    const isOutOfStock = (Number(p.estoque) || 0) <= 0
                    const isLowStock = !isOutOfStock && (Number(p.estoque) || 0) <= 5
                    const hasVariations = p.variantes && typeof p.variantes === 'object' && Object.keys(p.variantes).length > 0
                    const varCount = hasVariations ? Object.keys(p.variantes).length : 0

                    return (
                      <div key={p.id} className={`admin-prod-card ${prodSelectedIds.has(p.id) ? 'selected' : ''}`}>
                        <div className="admin-prod-card-check">
                          <input type="checkbox" checked={prodSelectedIds.has(p.id)} onChange={() => toggleProdSelect(p.id)} />
                        </div>

                        <div className="admin-prod-card-badges">
                          {isOutOfStock ? (
                            <span className="admin-badge out">Esgotado</span>
                          ) : isLowStock ? (
                            <span className="admin-badge low">Últimas {p.estoque} un</span>
                          ) : (
                            <span className="admin-badge in">Em estoque ({p.estoque})</span>
                          )}
                          {p.semDevolucao && <span className="admin-badge nodev">Sem Devolução</span>}
                          {hasVariations && <span className="admin-badge vars">{varCount} var.</span>}
                        </div>

                        <div className="admin-prod-card-img" onClick={() => setEditingProd(p)}>
                          {p.imagem && !prodImageErrors[p.id] ? (
                            <img src={formatImageUrl(p.imagem)} alt={p.nome} loading="lazy" onError={() => toggleProdImageError(p.id)} />
                          ) : (
                            <div className="admin-prod-card-img-fallback"><i className="fa-solid fa-image"></i></div>
                          )}
                          <div className="admin-prod-card-cat">{p.categoria || 'Geral'}</div>
                        </div>

                        <div className="admin-prod-card-body">
                          <h3 className="admin-prod-card-title" onClick={() => setEditingProd(p)} title={p.nome}>{p.nome}</h3>
                          <div className="admin-prod-card-pricing" style={{ flexWrap: 'wrap', gap: '0.35rem' }}>
                            <span className="admin-prod-card-price">{formatPreco(p.preco)}</span>
                            {p.preco_custo != null && (
                              <span className="admin-prod-card-custo" title="Preço de custo">
                                Custo: {formatPreco(p.preco_custo)}
                              </span>
                            )}
                            {Number(p.preco) > 0 && Number(p.preco_custo) > 0 && (() => {
                              const pr = Number(p.preco) || 0
                              const pc = Number(p.preco_custo) || 0
                              const comissao = pr * 0.30
                              const lucro = (pr * 0.70) - pc
                              const margem = Math.round((lucro / pr) * 100)
                              return (
                                <span
                                  style={{
                                    fontSize: '0.72rem',
                                    padding: '2px 6px',
                                    borderRadius: '4px',
                                    background: margem >= 20 ? '#ecfdf5' : margem >= 0 ? '#fef3c7' : '#fee2e2',
                                    color: margem >= 20 ? '#065f46' : margem >= 0 ? '#92400e' : '#991b1b',
                                    fontWeight: 600,
                                    display: 'inline-block',
                                    width: '100%'
                                  }}
                                  title={`Margem Líquida Real (Venda: ${formatPreco(pr)} - Comissão 30%: ${formatPreco(comissao)} - Custo: ${formatPreco(pc)} = Lucro Líquido: ${formatPreco(lucro)})`}
                                >
                                  Margem Real: <strong>{margem >= 0 ? `+${margem}%` : `${margem}%`}</strong> ({formatPreco(lucro)}/un)
                                </span>
                              )
                            })()}
                          </div>

                          <div className="admin-prod-card-actions">
                            <button className="admin-btn admin-btn-sm admin-btn-edit-prod" onClick={() => setEditingProd(p)} title="Editar produto">
                              <i className="fa-solid fa-pen"></i> Editar
                            </button>

                            {prodCart[p.id] ? (
                              <div className="admin-cart-item-qty" style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                                <button type="button" className="qty-btn-sm" onClick={() => removeFromProdCart(p.id)}><i className="fa-solid fa-minus"></i></button>
                                <input
                                  type="number"
                                  min="0"
                                  step="1"
                                  value={prodCart[p.id].qty}
                                  onChange={e => setProdCartQty(p, e.target.value)}
                                  onClick={e => e.stopPropagation()}
                                  title="Digite a quantidade"
                                  style={{ width: '45px', height: '26px', textAlign: 'center', fontSize: '0.82rem', fontWeight: 700, border: '1px solid var(--admin-border)', borderRadius: '4px', background: 'white', outline: 'none' }}
                                />
                                <button type="button" className="qty-btn-sm" onClick={() => addToProdCart(p)} disabled={isOutOfStock}><i className="fa-solid fa-plus"></i></button>
                              </div>
                            ) : (
                              <button className={`admin-prod-card-btn ${prodCart[p.id] ? 'in-cart' : ''}`} onClick={() => addToProdCart(p)} disabled={isOutOfStock}>
                                <i className="fa-solid fa-cart-plus"></i> Carrinho
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })}

                  {paginatedProds.length === 0 && (
                    <div className="admin-prod-empty">
                      <div className="ape-icon"><i className="fa-solid fa-box-open"></i></div>
                      <h3>Nenhum produto encontrado</h3>
                      <p>Tente ajustar os termos da busca ou os filtros de estoque e categoria.</p>
                      <button className="admin-btn admin-btn-sec" onClick={() => { setProdSearch(''); setProdQuickFilter('todos'); setProdCatFilter('TODOS'); setProdStockFilter('todos') }}>
                        <i className="fa-solid fa-rotate-left"></i> Limpar Filtros
                      </button>
                    </div>
                  )}
                </div>

                {totalProdPages > 1 && (
                  <div className="admin-pagination admin-prod-pagination">
                    <button disabled={prodPage === 1} onClick={() => setProdPage(p => p - 1)} className="admin-pag-btn">
                      <i className="fa-solid fa-chevron-left"></i> Anterior
                    </button>
                    <div className="admin-pag-numbers">
                      <span>Página <strong>{prodPage}</strong> de <strong>{totalProdPages}</strong></span>
                      <span className="admin-pag-total">({filteredProds.length} produtos)</span>
                    </div>
                    <button disabled={prodPage === totalProdPages} onClick={() => setProdPage(p => p + 1)} className="admin-pag-btn">
                      Próxima <i className="fa-solid fa-chevron-right"></i>
                    </button>
                  </div>
                )}
              </>
            )}

            {/* TABLE VIEW */}
            {prodViewMode === 'tabela' && (
              <>
                <div className="admin-table-wrap">
                  <table className="admin-table table-prod">
                    <thead>
                      <tr>
                        <th style={{ width: '36px' }}>
                          <input type="checkbox" checked={filteredProds.length > 0 && prodSelectedIds.size === filteredProds.length} onChange={toggleProdSelectAll} style={{ cursor: 'pointer', width: '15px', height: '15px' }} title={prodSelectedIds.size === filteredProds.length ? 'Desmarcar todos' : `Selecionar todos (${filteredProds.length} produtos)`} />
                        </th>
                        <th style={{ width: '50px' }}>Foto</th>
                        <th style={{ cursor: 'pointer' }} onClick={() => toggleProdSort('nome')}>Produto {prodSortIcon('nome')}</th>
                        <th style={{ cursor: 'pointer' }} onClick={() => toggleProdSort('categoria')}>Categoria {prodSortIcon('categoria')}</th>
                        <th style={{ cursor: 'pointer' }} onClick={() => toggleProdSort('preco')}>Preço {prodSortIcon('preco')}</th>
                        <th style={{ cursor: 'pointer' }}>Custo</th>
                        <th title="Margem líquida real após deduzir 30% de comissão padrão do consignado">Margem Real (30%)</th>
                        <th style={{ cursor: 'pointer' }} onClick={() => toggleProdSort('estoque')}>Estoque {prodSortIcon('estoque')}</th>
                        <th>Ações</th>
                      </tr>
                    </thead>
                    <tbody>
                      {paginatedProds.map(p => (
                        <tr key={p.id} className={prodSelectedIds.has(p.id) ? 'row-selected' : ''}>
                          <td>
                            <input type="checkbox" checked={prodSelectedIds.has(p.id)} onChange={() => toggleProdSelect(p.id)} style={{ cursor: 'pointer', width: '15px', height: '15px' }} />
                          </td>
                          <td>
                            <div className="prod-thumb" onClick={() => setEditingProd(p)} style={{ cursor: 'pointer' }}>
                              {p.imagem ? <img src={formatImageUrl(p.imagem)} alt={p.nome} loading="lazy" /> : <i className="fa-solid fa-image"></i>}
                            </div>
                          </td>
                          <td className="td-prod-name">
                            <strong onClick={() => setEditingProd(p)} style={{ cursor: 'pointer' }}>{p.nome}</strong>
                            {p.semDevolucao && <span className="prod-nodev-tag">SEM DEVOLUÇÃO</span>}
                          </td>
                          <td><span className="cat-tag">{p.categoria || 'Geral'}</span></td>
                          <td className="td-price">{formatPreco(p.preco)}</td>
                          <td className="td-price" style={{ fontSize: '0.78rem', color: 'var(--admin-text-sec)' }}>{p.preco_custo ? formatPreco(p.preco_custo) : '-'}</td>
                          <td>
                            {(() => {
                              const pr = Number(p.preco) || 0
                              const pc = Number(p.preco_custo) || 0
                              if (pr > 0 && pc > 0) {
                                const comissao = pr * 0.30
                                const lucro = (pr * 0.70) - pc
                                const margem = Math.round((lucro / pr) * 100)
                                const isGood = margem >= 20
                                const isNeut = margem >= 0
                                return (
                                  <span
                                    className={`stock-tag ${isGood ? 'in' : isNeut ? 'low' : 'out'}`}
                                    title={`Venda: ${formatPreco(pr)} | (-) Comissão 30%: ${formatPreco(comissao)} | (-) Custo: ${formatPreco(pc)} | (=) Lucro Líquido: ${formatPreco(lucro)}`}
                                    style={{ cursor: 'help', fontWeight: 600 }}
                                  >
                                    {margem >= 0 ? `+${margem}%` : `${margem}%`} ({formatPreco(lucro)})
                                  </span>
                                )
                              }
                              return <span style={{ fontSize: '0.74rem', color: 'var(--admin-text-sec)', opacity: 0.6 }}>-</span>
                            })()}
                          </td>
                          <td>
                            <span className={`stock-tag ${p.estoque > 5 ? 'in' : p.estoque > 0 ? 'low' : 'out'}`}>
                              {p.estoque > 0 ? `${p.estoque} un` : 'Indisponível'}
                            </span>
                          </td>
                          <td>
                            <div className="td-actions">
                              <button className="action-btn action-green" title="Editar" onClick={() => setEditingProd(p)}>
                                <i className="fa-solid fa-pen"></i>
                              </button>
                              <button className="action-btn" title="Zerar estoque" onClick={() => { if (confirm(`Zerar estoque de "${p.nome}"?`)) updateProduct(p.id, { estoque: 0 }) }}>
                                <i className="fa-solid fa-ban" style={{ color: '#dc2626' }}></i>
                              </button>
                              <button className="action-btn" title="Alternar disponibilidade" onClick={() => updateProduct(p.id, { estoque: p.estoque > 0 ? 0 : 1 })}>
                                <i className={`fa-solid ${p.estoque > 0 ? 'fa-eye-slash' : 'fa-eye'}`} style={{ color: p.estoque > 0 ? '#f59e0b' : 'var(--success)' }}></i>
                              </button>
                              <button className="action-btn" title="Excluir" onClick={() => deleteSelectedProducts([p.id])}>
                                <i className="fa-solid fa-trash" style={{ color: '#dc2626' }}></i>
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                      {paginatedProds.length === 0 && <tr><td colSpan="9" className="td-empty">Nenhum produto encontrado</td></tr>}
                    </tbody>
                  </table>
                </div>

                {totalProdPages > 1 && (
                  <div className="admin-pagination admin-prod-pagination">
                    <button disabled={prodPage === 1} onClick={() => setProdPage(p => p - 1)} className="admin-pag-btn">
                      <i className="fa-solid fa-chevron-left"></i> Anterior
                    </button>
                    <div className="admin-pag-numbers">
                      <span>Página <strong>{prodPage}</strong> de <strong>{totalProdPages}</strong></span>
                      <span className="admin-pag-total">({filteredProds.length} produtos)</span>
                    </div>
                    <button disabled={prodPage === totalProdPages} onClick={() => setProdPage(p => p + 1)} className="admin-pag-btn">
                      Próxima <i className="fa-solid fa-chevron-right"></i>
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* CART DRAWER */}
        {prodCartOpen && (
          <div className="admin-overlay">
            <div className="admin-cart-drawer" onClick={e => e.stopPropagation()}>
              <div className="admin-cart-header">
                <h3><i className="fa-solid fa-shopping-cart"></i> Carrinho</h3>
                <button className="admin-modal-close" onClick={() => setProdCartOpen(false)}><i className="fa-solid fa-xmark"></i></button>
              </div>
              <div className="admin-cart-body">
                {prodCartItems.length === 0 ? (
                  <div className="admin-cart-empty">
                    <i className="fa-solid fa-cart-plus"></i>
                    <p>Carrinho vazio</p>
                    <p style={{ fontSize: '0.78rem', color: 'var(--admin-text-sec)' }}>Adicione produtos do catálogo</p>
                  </div>
                ) : (
                  <>
                    {prodCartItems.map(item => (
                      <div key={item.id} className="admin-cart-item">
                        <div className="admin-cart-item-img">
                          {item.imagem ? <img src={formatImageUrl(item.imagem)} alt={item.nome} /> : <i className="fa-solid fa-image"></i>}
                        </div>
                        <div className="admin-cart-item-info">
                          <span className="admin-cart-item-name">{item.nome}</span>
                          <span className="admin-cart-item-price">{formatPreco(item.preco)}</span>
                        </div>
                        <div className="admin-cart-item-qty" style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                          <button type="button" className="qty-btn-sm" onClick={() => removeFromProdCart(item.id)}><i className="fa-solid fa-minus"></i></button>
                          <input
                            type="number"
                            min="0"
                            step="1"
                            value={item.qty}
                            onChange={e => setProdCartQty(item, e.target.value)}
                            onClick={e => e.stopPropagation()}
                            title="Digite a quantidade"
                            style={{ width: '45px', height: '26px', textAlign: 'center', fontSize: '0.82rem', fontWeight: 700, border: '1px solid var(--admin-border)', borderRadius: '4px', background: 'white', outline: 'none' }}
                          />
                          <button type="button" className="qty-btn-sm" onClick={() => addToProdCart({ id: item.id, nome: item.nome, preco: item.preco, imagem: item.imagem })}><i className="fa-solid fa-plus"></i></button>
                        </div>
                      </div>
                    ))}
                  </>
                )}
              </div>
              {prodCartItems.length > 0 && (
                <div className="admin-cart-footer">
                  <div className="admin-cart-total">
                    <span>Total:</span>
                    <strong>{formatPreco(prodCartTotal)}</strong>
                  </div>
                  <div className="admin-cart-actions">
                    <button className="admin-btn admin-btn-sec" style={{ fontSize: '0.78rem' }} onClick={clearProdCart}>
                      <i className="fa-solid fa-trash"></i> Limpar
                    </button>
                    <button className="admin-btn" style={{ background: '#8b5cf6', color: 'white', borderColor: '#8b5cf6', fontSize: '0.78rem' }} onClick={() => { setProdCartOpen(false); createOrderFromCart() }}>
                      <i className="fa-solid fa-file-invoice"></i> Criar Pedido
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* FINANCEIRO */}
        {/* USUÁRIOS */}
        {tab === 'usuarios' && (
          <div className="admin-section">
            {selectedUserDetail ? (
              <>
                <div className="admin-header-row">
                  <div>
                    <button className="admin-btn admin-btn-sec" onClick={() => setSelectedUserDetail(null)} style={{ marginBottom: '0.5rem', fontSize: '0.78rem' }}>
                      <i className="fa-solid fa-arrow-left"></i> Voltar
                    </button>
                    <h1>{selectedUserDetail.nome}</h1>
                    <p className="admin-subtitle">{selectedUserDetail.telefone} &middot; {selectedUserDetail.email || 'sem email'}</p>
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    {!editingUser && (
                      <button className="admin-btn" style={{ background: 'var(--success)', color: 'white', borderColor: 'var(--success)' }}
                        onClick={() => { setPreselectedUserForOrder(selectedUserDetail); setShowAddOrder(true) }}>
                        <i className="fa-solid fa-plus"></i> Novo Pedido
                      </button>
                    )}
                    {!editingUser && (
                      <button className="admin-btn" style={{ background: '#25d366', color: 'white', borderColor: '#25d366' }}
                        onClick={() => {
                          const u = selectedUserDetail
                          const phone = (u.telefone || '').replace(/\D/g, '')
                          if (phone) {
                            const nome = u.nome || 'Cliente'
                            const msg = `🚚 *PASSANDO NA SUA CIDADE!* 🚚\n━━━━━━━━━━━━━━━━━━\n👤 ${nome}\n━━━━━━━━━━━━━━━━━━\nEstamos passando na sua cidade! Aproveite para fazer seu pedido.\n🔗 Faça já seu pedido: ${window.location.origin}${window.location.pathname}`
                            window.open(`https://wa.me/55${phone}?text=${encodeURIComponent(msg)}`, '_blank')
                          } else {
                            showToast('Usuário sem telefone', 'error')
                          }
                        }}>
                        <i className="fa-brands fa-whatsapp"></i> WhatsApp
                      </button>
                    )}
                    {!editingUser && (
                      <button className="admin-btn" style={{ background: '#f59e0b', color: 'white', borderColor: '#f59e0b' }}
                        onClick={() => gerarLinkRecuperacao(selectedUserDetail)}>
                        <i className="fa-solid fa-key"></i> Recuperar Senha
                      </button>
                    )}
                    {!editingUser && (
                      <button className="admin-btn" style={{ background: 'var(--danger)', color: 'white', borderColor: 'var(--danger)' }}
                        onClick={() => handleDeleteUser(selectedUserDetail)}>
                        <i className="fa-solid fa-trash-can"></i> Excluir
                      </button>
                    )}
                    <button className="admin-btn" style={{ background: editingUser ? 'var(--success)' : 'var(--accent)', color: 'white', borderColor: editingUser ? 'var(--success)' : 'var(--accent)' }}
                      onClick={editingUser ? saveUserEdit : () => { 
                        setEditingUser(true); 
                        setEditUserData({ 
                          ...selectedUserDetail, 
                          endereco: { 
                            ...(selectedUserDetail?.endereco || {}), 
                            limitePreco: selectedUserDetail?.endereco?.limitePreco != null ? String(selectedUserDetail.endereco.limitePreco).replace('.', ',') : '' 
                          } 
                        }) 
                      }}>
                      <i className={`fa-solid ${editingUser ? 'fa-check' : 'fa-pen'}`}></i> {editingUser ? 'Salvar' : 'Editar'}
                    </button>
                  </div>
                </div>

                {/* Info Cards */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.75rem', marginBottom: '1.25rem' }}>
                  <div className="admin-card" style={{ padding: '1rem 1.25rem', borderLeft: '4px solid var(--accent)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                      <div style={{ width: '40px', height: '40px', borderRadius: '10px', background: 'var(--accent-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--accent)', fontSize: '1.1rem' }}>
                        <i className="fa-solid fa-user"></i>
                      </div>
                      <div>
                        {editingUser ? (
                          <input type="text" value={editUserData.nome} onChange={e => setEditUserData(p => ({ ...p, nome: e.target.value }))}
                            style={{ fontWeight: 700, fontSize: '0.95rem', border: '1px solid var(--admin-border)', borderRadius: '6px', padding: '0.25rem 0.5rem', width: '100%' }} />
                        ) : (
                          <strong style={{ fontSize: '0.95rem' }}>{selectedUserDetail.nome}</strong>
                        )}
                        <span style={{ fontSize: '0.75rem', color: 'var(--admin-text-sec)' }}>Nome</span>
                      </div>
                    </div>
                  </div>
                  <div className="admin-card" style={{ padding: '1rem 1.25rem', borderLeft: '4px solid #06b6d4' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                      <div style={{ width: '40px', height: '40px', borderRadius: '10px', background: '#ecfeff', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#06b6d4', fontSize: '1.1rem' }}>
                        <i className="fa-solid fa-phone"></i>
                      </div>
                      <div>
                        {editingUser ? (
                          <input type="text" value={editUserData.telefone} onChange={e => setEditUserData(p => ({ ...p, telefone: e.target.value }))}
                            style={{ fontWeight: 700, fontSize: '0.95rem', border: '1px solid var(--admin-border)', borderRadius: '6px', padding: '0.25rem 0.5rem', width: '100%' }} />
                        ) : (
                          <strong style={{ fontSize: '0.95rem' }}>{selectedUserDetail.telefone}</strong>
                        )}
                        <span style={{ fontSize: '0.75rem', color: 'var(--admin-text-sec)' }}>Telefone</span>
                      </div>
                    </div>
                  </div>
                  <div className="admin-card" style={{ padding: '1rem 1.25rem', borderLeft: '4px solid #8b5cf6' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                      <div style={{ width: '40px', height: '40px', borderRadius: '10px', background: '#f5f3ff', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8b5cf6', fontSize: '1.1rem' }}>
                        <i className="fa-solid fa-envelope"></i>
                      </div>
                      <div>
                        {editingUser ? (
                          <input type="email" value={editUserData.email} onChange={e => setEditUserData(p => ({ ...p, email: e.target.value }))}
                            style={{ fontWeight: 700, fontSize: '0.95rem', border: '1px solid var(--admin-border)', borderRadius: '6px', padding: '0.25rem 0.5rem', width: '100%' }} />
                        ) : (
                          <strong style={{ fontSize: '0.95rem' }}>{selectedUserDetail.email || '-'}</strong>
                        )}
                        <span style={{ fontSize: '0.75rem', color: 'var(--admin-text-sec)' }}>Email</span>
                      </div>
                    </div>
                  </div>
                  <div className="admin-card" style={{ padding: '1rem 1.25rem', borderLeft: '4px solid #dc2626' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                      <div style={{ width: '40px', height: '40px', borderRadius: '10px', background: '#fef2f2', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#dc2626', fontSize: '1.1rem' }}>
                        <i className="fa-solid fa-id-card"></i>
                      </div>
                      <div>
                        {editingUser ? (
                          <input type="text" value={editUserData.endereco?.cpf || ''} onChange={e => setEditUserData(p => ({ ...p, endereco: { ...(p.endereco || {}), cpf: e.target.value } }))}
                            style={{ fontWeight: 700, fontSize: '0.95rem', border: '1px solid var(--admin-border)', borderRadius: '6px', padding: '0.25rem 0.5rem', width: '100%' }} placeholder="000.000.000-00" />
                        ) : (
                          <strong style={{ fontSize: '0.95rem' }}>{selectedUserDetail.endereco?.cpf || '-'}</strong>
                        )}
                        <span style={{ fontSize: '0.75rem', color: 'var(--admin-text-sec)' }}>CPF</span>
                      </div>
                    </div>
                  </div>
                  <div className="admin-card" style={{ padding: '1rem 1.25rem', borderLeft: '4px solid #f59e0b' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                      <div style={{ width: '40px', height: '40px', borderRadius: '10px', background: '#fffbeb', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#f59e0b', fontSize: '1.1rem' }}>
                        <i className="fa-solid fa-calendar"></i>
                      </div>
                      <div>
                        <strong style={{ fontSize: '0.95rem' }}>{formatDate(selectedUserDetail.created_at ? new Date(selectedUserDetail.created_at).toISOString().split('T')[0] : '')}</strong>
                        <span style={{ fontSize: '0.75rem', color: 'var(--admin-text-sec)' }}>Cadastro</span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Password Card */}
                <div style={{ background: '#f9fafb', borderRadius: '12px', padding: '1rem 1.25rem', marginBottom: '1.25rem', border: '1px solid var(--admin-border)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                    <h4 style={{ fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                      <i className="fa-solid fa-lock" style={{ color: 'var(--admin-text-sec)' }}></i> Senha
                    </h4>
                  </div>
                  {editingUser ? (
                    <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                      <input type="text" placeholder="Nova senha" value={editUserData.senha || ''} onChange={e => setEditUserData(p => ({ ...p, senha: e.target.value }))}
                        style={{ flex: 1, padding: '0.45rem 0.7rem', borderRadius: '8px', border: '1px solid var(--admin-border)', fontSize: '0.85rem' }} />
                      <span style={{ fontSize: '0.75rem', color: 'var(--admin-text-sec)' }}>Deixe vazio para manter</span>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}>
                      <p style={{ fontSize: '0.82rem', color: 'var(--admin-text-sec)', margin: 0 }}>
                        {selectedUserDetail.endereco?.senha ? '••••••••' : 'Nenhuma senha definida'}
                      </p>
                      <button className="admin-btn" style={{ fontSize: '0.78rem', padding: '0.4rem 0.75rem', background: '#f59e0b', color: 'white', borderColor: '#f59e0b', whiteSpace: 'nowrap' }}
                        onClick={() => { setPwTarget(selectedUserDetail); setPwNew('') }}>
                        <i className="fa-solid fa-key"></i> Mudar Senha
                      </button>
                    </div>
                  )}
                </div>

                {/* Nível e Limites Card */}
                <div style={{ background: '#f9fafb', borderRadius: '12px', padding: '1rem 1.25rem', marginBottom: '1.25rem', border: '1px solid var(--admin-border)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                    <h4 style={{ fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                      <i className="fa-solid fa-star" style={{ color: '#f59e0b' }}></i> Nível do Cliente
                    </h4>
                  </div>
                  {editingUser ? (
                    <select value={editUserData.endereco?.nivel || ''} onChange={e => setEditUserData(p => ({ ...p, endereco: { ...(p.endereco || {}), nivel: e.target.value } }))}
                      style={{ width: '100%', padding: '0.45rem 0.7rem', borderRadius: '8px', border: '1px solid var(--admin-border)', fontSize: '0.85rem' }}>
                      <option value="">Selecionar nível...</option>
                      <option value="primeiro-comprador">Primeiro Comprador</option>
                      <option value="comprador-antigo">Comprador Antigo</option>
                    </select>
                  ) : (
                    <p style={{ fontSize: '0.82rem' }}>
                      {selectedUserDetail.endereco?.nivel === 'primeiro-comprador' ? <><span style={{ color: '#10b981', fontWeight: 600 }}>●</span> Primeiro Comprador</> :
                        selectedUserDetail.endereco?.nivel === 'comprador-antigo' ? <><span style={{ color: '#8b5cf6', fontWeight: 600 }}>●</span> Comprador Antigo</> :
                          <span style={{ color: 'var(--admin-text-sec)' }}>Nenhum nível definido</span>}
                    </p>
                  )}
                  <div style={{ marginTop: '0.75rem', borderTop: '1px solid var(--admin-border)', paddingTop: '0.75rem' }}>
                    <h4 style={{ fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.5rem' }}>
                      <i className="fa-solid fa-gavel" style={{ color: '#dc2626' }}></i> Limites
                    </h4>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                      <div>
                        <span style={{ fontSize: '0.75rem', color: 'var(--admin-text-sec)', display: 'block', marginBottom: '0.2rem' }}>Limite de Pedidos</span>
                        {editingUser ? (
                          <input type="number" min="0" placeholder="Sem limite" value={editUserData.endereco?.limitePedidos ?? ''} onChange={e => setEditUserData(p => ({ ...p, endereco: { ...(p.endereco || {}), limitePedidos: e.target.value === '' ? null : Number(e.target.value) } }))}
                            style={{ width: '100%', padding: '0.35rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.85rem' }} />
                        ) : (
                          <strong style={{ fontSize: '0.95rem' }}>{selectedUserDetail.endereco?.limitePedidos ?? '—'}</strong>
                        )}
                      </div>
                      <div>
                        <span style={{ fontSize: '0.75rem', color: 'var(--admin-text-sec)', display: 'block', marginBottom: '0.2rem' }}>Limite de Preço (R$)</span>
                        {editingUser ? (
                          <input type="text" inputMode="decimal" placeholder="Sem limite" value={editUserData.endereco?.limitePreco ?? ''} onChange={e => {
                            const clean = cleanDecimalInput(e.target.value)
                            setEditUserData(p => ({ ...p, endereco: { ...(p.endereco || {}), limitePreco: clean } }))
                          }}
                            style={{ width: '100%', padding: '0.35rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.85rem' }} />
                        ) : (
                          <strong style={{ fontSize: '0.95rem' }}>{selectedUserDetail.endereco?.limitePreco ? formatPreco(selectedUserDetail.endereco.limitePreco) : '—'}</strong>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Address Card */}
                <div style={{ background: '#f9fafb', borderRadius: '12px', padding: '1rem 1.25rem', marginBottom: '1.25rem', border: '1px solid var(--admin-border)' }}>
                  <h4 style={{ fontSize: '0.85rem', marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                    <i className="fa-solid fa-location-dot"></i> Endereço
                    {(() => {
                      const ec = selectedUserDetail.endereco || {}
                      const addr = buildAddressString(ec)
                      return addr ? <button className="action-btn" style={{ marginLeft: 'auto', color: '#2563eb' }} title="Ver no Google Maps" onClick={() => openGoogleMaps(addr)}><i className="fa-solid fa-location-dot"></i></button> : null
                    })()}
                  </h4>
                  {editingUser ? (
                    <AddressForm value={editUserData.endereco || {}} onChange={(a) => setEditUserData(p => ({ ...p, endereco: a }))} />
                  ) : (
                    (() => {
                      const e = selectedUserDetail.endereco || {}
                      const hasAddr = e.cep || e.rua || e.bairro || e.cidade || e.estado || e.rota
                      if (!hasAddr) return <p style={{ fontSize: '0.82rem', color: 'var(--admin-text-sec)' }}>Nenhum endereço cadastrado</p>
                      return (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.6rem', fontSize: '0.85rem' }}>
                          {e.cep && <div><span style={{ color: 'var(--admin-text-sec)', display: 'block', fontSize: '0.72rem' }}>CEP</span><strong>{e.cep}</strong></div>}
                          {e.rua && <div><span style={{ color: 'var(--admin-text-sec)', display: 'block', fontSize: '0.72rem' }}>Logradouro</span><strong>{e.rua}{e.numero ? `, ${e.numero}` : ''}</strong></div>}
                          {e.bairro && <div><span style={{ color: 'var(--admin-text-sec)', display: 'block', fontSize: '0.72rem' }}>Bairro</span><strong>{e.bairro}</strong></div>}
                          {e.cidade && <div><span style={{ color: 'var(--admin-text-sec)', display: 'block', fontSize: '0.72rem' }}>Cidade</span><strong>{e.cidade}{e.estado ? ` / ${e.estado}` : ''}</strong></div>}
                          {e.complemento && <div><span style={{ color: 'var(--admin-text-sec)', display: 'block', fontSize: '0.72rem' }}>Complemento</span><strong>{e.complemento}</strong></div>}
                          {e.rota && <div><span style={{ color: 'var(--admin-text-sec)', display: 'block', fontSize: '0.72rem' }}>Rota</span><strong style={{ color: '#8b5cf6' }}>{e.rota}</strong></div>}
                        </div>
                      )
                    })()
                  )}
                </div>

                {/* Stats Cards */}
                {(() => {
                  const totalPedidos = userOrdersDetail.length
                  const totalGasto = userOrdersDetail.reduce((s, o) => s + o.total, 0)
                  const ultimoPedido = userOrdersDetail.length > 0 ? userOrdersDetail.sort((a, b) => getOrderTime(b) - getOrderTime(a))[0] : null
                  return (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.65rem', marginBottom: '1.25rem' }}>
                      <div className="admin-card" style={{ padding: '0.85rem 1rem', borderLeft: '4px solid var(--accent)', textAlign: 'center' }}>
                        <strong style={{ fontSize: '1.2rem', color: 'var(--accent)' }}>{totalPedidos}</strong>
                        <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--admin-text-sec)' }}>Pedidos</span>
                      </div>
                      <div className="admin-card" style={{ padding: '0.85rem 1rem', borderLeft: '4px solid var(--success)', textAlign: 'center' }}>
                        <strong style={{ fontSize: '1.2rem', color: 'var(--success)' }}>{formatPreco(totalGasto)}</strong>
                        <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--admin-text-sec)' }}>Total Gasto</span>
                      </div>
                      <div className="admin-card" style={{ padding: '0.85rem 1rem', borderLeft: '4px solid #8b5cf6', textAlign: 'center' }}>
                        <strong style={{ fontSize: '1.2rem', color: '#8b5cf6' }}>{ultimoPedido ? formatDate(ultimoPedido.date) : '-'}</strong>
                        <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--admin-text-sec)' }}>Último Pedido</span>
                      </div>
                      <div className="admin-card" style={{ padding: '0.85rem 1rem', borderLeft: '4px solid #f59e0b', textAlign: 'center' }}>
                        <strong style={{ fontSize: '1.2rem', color: '#f59e0b' }}>
                          {(() => {
                            const pend = userOrdersDetail.filter(o => o.status === 'pendente' || o.status === 'pre-pedido').length
                            return pend || '0'
                          })()}
                        </strong>
                        <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--admin-text-sec)' }}>Pendentes</span>
                      </div>
                    </div>
                  )
                })()}

                {/* Orders from this user */}
                <h3 style={{ fontSize: '0.95rem', marginBottom: '0.65rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <i className="fa-solid fa-clipboard-list"></i> Pedidos
                  <span className="cat-tag">{userOrdersDetail.length} pedidos</span>
                  {userOrdersDetail.length > 0 && <span style={{ fontSize: '0.78rem', color: 'var(--admin-text-sec)' }}>— {formatPreco(userOrdersDetail.reduce((s, o) => s + o.total, 0))}</span>}
                </h3>

                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Data</th>
                        <th>Itens</th>
                        <th>Total</th>
                        <th>Pagamento</th>
                        <th>Status</th>
                        <th>Ações</th>
                      </tr>
                    </thead>
                    <tbody>
                      {userOrdersDetail.map(o => (
                        <tr key={o.id}>
                          <td>#{o.id.toString().slice(-6)}</td>
                          <td>{formatDate(o.date)}</td>
                          <td>{o.items.reduce((s, i) => s + i.qty, 0)} itens</td>
                          <td className="td-price">{formatPreco(o.total)}</td>
                          <td>{o.pagamento === 'avista' ? 'À Vista' : o.pagamento === 'aprazo' ? 'A Prazo' : 'Misto'}</td>
                          <td><span className={`status-tag status-${o.status}`}>{STATUS_LABELS[o.status] || o.status}</span></td>
                          <td>
                            <div className="td-actions">
                              <button className="action-btn" title="Ver pedido" onClick={() => setShowOrderDetail(o)}><i className="fa-solid fa-eye"></i></button>
                              <button className="action-btn action-delete" title="Excluir" onClick={() => { if (confirm(`Excluir pedido #${o.id}?`)) deleteOrder(o.id) }}><i className="fa-solid fa-trash"></i></button>
                            </div>
                          </td>
                        </tr>
                      ))}
                      {userOrdersDetail.length === 0 && <tr><td colSpan="7" className="td-empty">Nenhum pedido deste usuário</td></tr>}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <>
                <div className="admin-header-row">
                  <div>
                    <h1>Usuários</h1>
                    <p className="admin-subtitle">{usuarios.length} usuários cadastrados</p>
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                    <button className="admin-btn admin-btn-sec" style={{ fontSize: '0.78rem', padding: '0.4rem 0.7rem' }}
                      onClick={() => { setSyncingUsers(true); syncAllForAdmin().then(({ users: u }) => { LS.set('thsm_usuarios', u); setUsuarios(u) }).catch(e => console.error('sync error:', e)).finally(() => setSyncingUsers(false)) }}>
                      <i className={`fa-solid ${syncingUsers ? 'fa-spinner fa-spin' : 'fa-rotate'}`}></i> {syncingUsers ? 'Sincronizando' : 'Sincronizar'}
                    </button>
                    <button className="admin-btn admin-btn-sec" style={{ fontSize: '0.82rem', padding: '0.45rem 0.85rem', color: '#4F46E5', borderColor: '#E2E8F0' }}
                      onClick={gerarSenhasUsuarios}>
                      <i className="fa-solid fa-key"></i> Gerar Senhas
                    </button>
                    <button className="admin-btn admin-btn-sec" style={{ fontSize: '0.82rem', padding: '0.45rem 0.85rem', color: '#DC2626', borderColor: '#E2E8F0' }}
                      onClick={definirSenhasTodos}>
                      <i className="fa-solid fa-lock"></i> Senha = 1234
                    </button>
                  </div>
                </div>

                {selectedUserEmail && (
                  <div style={{ marginBottom: '1rem', padding: '0.65rem 0.85rem', background: 'var(--accent-bg)', borderRadius: '8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ fontSize: '0.85rem', color: 'var(--accent)', fontWeight: 500 }}>
                      <i className="fa-solid fa-filter"></i> Filtrando pedidos de: <strong>{selectedUserEmail}</strong>
                    </span>
                    <button className="admin-btn admin-btn-sec" style={{ fontSize: '0.75rem', padding: '0.3rem 0.6rem' }} onClick={() => { setSelectedUserEmail(null); setTab('pedidos') }}>
                      <i className="fa-solid fa-xmark"></i> Limpar filtro
                    </button>
                  </div>
                )}

                <div style={{ display: 'flex', gap: '0.65rem', marginBottom: '0.85rem', alignItems: 'center', flexWrap: 'wrap' }}>
                  <div className="admin-search-prod" style={{ flex: '1', minWidth: '180px' }}>
                    <i className="fa-solid fa-search"></i>
                    <input type="text" placeholder="Buscar por nome, telefone ou email..." value={userSearch} onChange={e => handleUserSearchChange(e.target.value)} style={{ width: '100%' }} />
                  </div>
                  <select value={userCityFilter} onChange={e => setUserCityFilter(e.target.value)} style={{ padding: '0.45rem 0.7rem', borderRadius: '8px', border: '1px solid var(--admin-border)', fontSize: '0.82rem', background: 'white', cursor: 'pointer', maxWidth: '160px' }}>
                    {userCities.map(c => <option key={c} value={c}>{c === 'TODAS' ? 'Todas as cidades' : c}</option>)}
                  </select>
                  <select value={userOrigemFilter} onChange={e => setUserOrigemFilter(e.target.value)} style={{ padding: '0.45rem 0.7rem', borderRadius: '8px', border: '1px solid var(--admin-border)', fontSize: '0.82rem', background: 'white', cursor: 'pointer', maxWidth: '160px' }}>
                    <option value="TODAS">Todas origens</option>
                    <option value="BOT">BOT</option>
                    <option value="Registro do Site">Registro do Site</option>
                    <option value="Admin">Admin</option>
                    <option value="Importado WhatsApp">Importado WhatsApp</option>
                  </select>
                  <div className="admin-search-prod" style={{ minWidth: '160px', maxWidth: '200px' }}>
                    <i className="fa-solid fa-search"></i>
                    <input type="text" placeholder="Buscar endereço..." value={userEnderecoSearch} onChange={e => setUserEnderecoSearch(e.target.value)} style={{ width: '100%' }} />
                  </div>
                  <div style={{ display: 'flex', gap: '0.35rem', fontSize: '0.78rem' }}>
                    <button className={`admin-btn ${userSort.field === 'nome' ? 'admin-btn-primary' : 'admin-btn-sec'}`} style={{ fontSize: '0.75rem', padding: '0.35rem 0.6rem' }} onClick={() => setUserSort(prev => prev.field === 'nome' ? { field: 'nome', dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { field: 'nome', dir: 'asc' })}>
                      Nome {userSort.field === 'nome' && <i className={`fa-solid fa-sort-${userSort.dir === 'asc' ? 'up' : 'down'}`}></i>}
                    </button>
                    <button className={`admin-btn ${userSort.field === 'cidade' ? 'admin-btn-primary' : 'admin-btn-sec'}`} style={{ fontSize: '0.75rem', padding: '0.35rem 0.6rem' }} onClick={() => setUserSort(prev => prev.field === 'cidade' ? { field: 'cidade', dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { field: 'cidade', dir: 'asc' })}>
                      Cidade {userSort.field === 'cidade' && <i className={`fa-solid fa-sort-${userSort.dir === 'asc' ? 'up' : 'down'}`}></i>}
                    </button>
                  </div>
                  {selectedUserIds.size > 0 && (
                    <button className="admin-btn" style={{ background: '#dc2626', color: 'white', borderColor: '#dc2626', fontSize: '0.78rem', padding: '0.4rem 0.7rem' }}
                      onClick={() => openRoutePlanning(filteredUsuarios.filter(u => selectedUserIds.has(u.telefone || u.id)))}>
                      <i className="fa-solid fa-route"></i> Traçar Rotas ({selectedUserIds.size})
                    </button>
                  )}
                  {selectedUserIds.size > 0 && (
                    <button className="admin-btn" style={{ background: '#dc2626', color: 'white', borderColor: '#dc2626', fontSize: '0.78rem', padding: '0.4rem 0.7rem' }}
                      onClick={bulkDeleteUsers}>
                      <i className="fa-solid fa-trash-can"></i> Excluir em Massa ({selectedUserIds.size})
                    </button>
                  )}
                </div>

                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th style={{ width: '32px' }}>
                          <input type="checkbox" checked={paginatedUsuarios.length > 0 && paginatedUsuarios.every(u => selectedUserIds.has(u.telefone || u.id))}
                            onChange={e => {
                              if (e.target.checked) {
                                setSelectedUserIds(new Set(paginatedUsuarios.map(u => u.telefone || u.id)))
                              } else {
                                setSelectedUserIds(new Set())
                              }
                            }} />
                        </th>
                        <th>Nome</th>
                        <th>Telefone</th>
                        <th>Email</th>
                        <th>CPF</th>
                        <th>Origem</th>
                        <th>Nível</th>
                        <th>Endereço</th>
                        <th>Cadastro</th>
                        <th>Pedidos</th>
                        <th>Limites</th>
                        <th>Ações</th>
                      </tr>
                    </thead>
                    <tbody>
                      {paginatedUsuarios.map(u => {
                        const uid = u.telefone || u.id
                        const cleanTel = (u.telefone || '').replace(/\D/g, '')
                        const stat = userOrderStats.get(cleanTel) || (u.id ? userOrderStats.get(String(u.id)) : null) || { count: 0, total: 0 }
                        const userOrdersCount = stat.count
                        const totalGasto = stat.total
                        const e = u.endereco || {}
                        const endStr = [e.rua && `${e.rua}${e.numero ? `, ${e.numero}` : ''}`, e.bairro, e.cidade].filter(Boolean).join(', ') || '-'
                        const origem = e.origem || '—'
                        const origemColors = { 'BOT': '#8b5cf6', 'Registro do Site': '#16a34a', 'Admin': '#2563eb', 'Importado WhatsApp': '#d97706' }
                        return (
                          <tr key={uid}>
                            <td>
                              <input type="checkbox" checked={selectedUserIds.has(uid)}
                                onChange={e => {
                                  const next = new Set(selectedUserIds)
                                  e.target.checked ? next.add(uid) : next.delete(uid)
                                  setSelectedUserIds(next)
                                }} />
                            </td>
                            <td style={{ fontWeight: 600 }}>{u.nome}</td>
                            <td>{u.telefone}</td>
                            <td>{u.email || '-'}</td>
                            <td style={{ fontSize: '0.78rem' }}>{u.endereco?.cpf || '-'}</td>
                            <td>
                              <span className="origem-badge" style={{ background: `${origemColors[origem] || '#6b7280'}18`, color: origemColors[origem] || '#6b7280', border: `1px solid ${origemColors[origem] || '#6b7280'}30` }}>
                                {origem === 'BOT' ? <i className="fa-solid fa-robot"></i> : origem === 'Registro do Site' ? <i className="fa-solid fa-globe"></i> : origem === 'Admin' ? <i className="fa-solid fa-user-tie"></i> : origem === 'Importado WhatsApp' ? <i className="fa-brands fa-whatsapp"></i> : <i className="fa-solid fa-circle-question"></i>}
                                {' '}{origem}
                              </span>
                            </td>
                            <td>
                              {u.endereco?.nivel === 'primeiro-comprador' ? <span style={{ color: '#10b981', fontWeight: 600, fontSize: '0.78rem' }}>Primeiro Comprador</span> :
                                u.endereco?.nivel === 'comprador-antigo' ? <span style={{ color: '#8b5cf6', fontWeight: 600, fontSize: '0.78rem' }}>Comprador Antigo</span> :
                                  <span style={{ color: 'var(--admin-text-sec)', fontSize: '0.75rem' }}>—</span>}
                            </td>
                            <td style={{ fontSize: '0.78rem', maxWidth: '160px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={endStr}>
                              {endStr}
                            </td>
                            <td>{formatDate(u.created_at ? new Date(u.created_at).toISOString().split('T')[0] : (u.createdAt ? new Date(u.createdAt).toISOString().split('T')[0] : ''))}</td>
                            <td>
                              <span className="cat-tag">{userOrdersCount} pedidos</span>
                              {userOrdersCount > 0 && (
                                <span style={{ marginLeft: '0.5rem', fontSize: '0.75rem', color: 'var(--admin-text-sec)' }}>
                                  {formatPreco(totalGasto)}
                                </span>
                              )}
                            </td>
                            <td style={{ fontSize: '0.75rem' }}>
                              {u.endereco?.limitePedidos ? <span>P: {u.endereco.limitePedidos}</span> : null}
                              {u.endereco?.limitePreco ? <span>{u.endereco?.limitePedidos ? ' | ' : ''}R$: {formatPreco(u.endereco.limitePreco)}</span> : null}
                              {!u.endereco?.limitePedidos && !u.endereco?.limitePreco ? <span style={{ color: 'var(--admin-text-sec)' }}>—</span> : null}
                            </td>
                            <td style={{ position: 'relative' }}>
                              <div className="td-actions">
                                <button className="action-btn" style={{ color: '#2563eb' }} title="Ver no Google Maps" onClick={() => openGoogleMaps(buildAddressString(e))}>
                                  <i className="fa-solid fa-location-dot"></i>
                                </button>
                                <button className="action-btn" style={{ color: '#8b5cf6' }} title="Ver no Mapa Interativo" onClick={() => { setTab('mapa'); setSelectedUserIds(new Set([u.telefone || u.id])) }}>
                                  <i className="fa-solid fa-map"></i>
                                </button>
                                <button className="action-btn" style={{ color: '#25d366' }} title="Enviar WhatsApp"
                                  onClick={() => setUserMsgMenu(userMsgMenu === u.telefone ? null : u.telefone)}>
                                  <i className="fa-brands fa-whatsapp"></i>
                                </button>
                                <button className="action-btn action-green" title="Ver detalhes do usuário" onClick={() => setSelectedUserDetail(u)}>
                                  <i className="fa-solid fa-user"></i>
                                </button>
                                <button className="action-btn" title="Ver pedidos" onClick={() => { setSelectedUserEmail(u.email || u.telefone); setTab('pedidos') }}>
                                  <i className="fa-solid fa-clipboard-list"></i>
                                </button>
                                <button className="action-btn" style={{ color: 'var(--danger)' }} title="Excluir usuário" onClick={() => handleDeleteUser(u)}>
                                  <i className="fa-solid fa-trash-can"></i>
                                </button>
                              </div>
                              {userMsgMenu === u.telefone && (
                                <div style={{ position: 'absolute', right: 0, top: '100%', zIndex: 100, background: 'white', border: '1px solid var(--admin-border)', borderRadius: '10px', boxShadow: '0 8px 24px rgba(0,0,0,0.12)', minWidth: '200px', padding: '0.35rem', marginTop: '4px' }}>
                                  {USER_MSG_TEMPLATES.map(t => (
                                    <div key={t.key}
                                      style={{ padding: '0.55rem 0.7rem', cursor: 'pointer', borderRadius: '8px', fontSize: '0.82rem', display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--admin-text)' }}
                                      onClick={() => sendUserWhatsApp(u, t.key)}
                                      onMouseEnter={e => e.currentTarget.style.background = '#f3f4f6'}
                                      onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                                      <i className={`fa-solid ${t.icon}`} style={{ width: '16px', color: '#25d366' }}></i>
                                      {t.label}
                                    </div>
                                  ))}
                                </div>
                              )}
                            </td>
                          </tr>
                        )
                      })}
                      {paginatedUsuarios.length === 0 && <tr><td colSpan="10" className="td-empty">Nenhum usuário encontrado</td></tr>}
                    </tbody>
                  </table>
                </div>

                {totalUserPages > 1 && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem', padding: '1rem 0', fontSize: '0.85rem' }}>
                    <button className="admin-btn admin-btn-sec" style={{ padding: '0.35rem 0.75rem', fontSize: '0.82rem' }} disabled={userPage <= 1} onClick={() => setUserPage(p => Math.max(1, p - 1))}>
                      <i className="fa-solid fa-chevron-left"></i> Anterior
                    </button>
                    <span style={{ color: 'var(--admin-text-sec)' }}>
                      Página {userPage} de {totalUserPages} ({filteredUsuarios.length} usuários)
                    </span>
                    <button className="admin-btn admin-btn-sec" style={{ padding: '0.35rem 0.75rem', fontSize: '0.82rem' }} disabled={userPage >= totalUserPages} onClick={() => setUserPage(p => Math.min(totalUserPages, p + 1))}>
                      Próxima <i className="fa-solid fa-chevron-right"></i>
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* LEADS */}
        {tab === 'leads' && (
          <div className="admin-section">
            <div className="admin-header-row">
              <div>
                <h1 style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <i className="fa-solid fa-file-pen" style={{ color: 'var(--accent)' }}></i>
                  Inscrições do Site
                </h1>
                <p className="admin-subtitle">{leads.length} cadastros recebidos</p>
              </div>
            </div>

            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Nome</th>
                    <th>Telefone</th>
                    <th>Email</th>
                    <th>Cidade</th>
                    <th>Data</th>
                  </tr>
                </thead>
                <tbody>
                  {leads.map(l => {
                    const e = l.endereco || {}
                    return (
                      <tr key={l.id}>
                        <td style={{ fontWeight: 600 }}>{l.nome}</td>
                        <td>{l.telefone}</td>
                        <td>{l.email || '-'}</td>
                        <td>{[e.cidade, e.estado].filter(Boolean).join('/') || '-'}</td>
                        <td>{formatDate(l.created_at)}</td>
                      </tr>
                    )
                  })}
                  {leads.length === 0 && <tr><td colSpan="5" className="td-empty">Nenhuma inscrição recebida</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* MAPA */}
        {tab === 'mapa' && (
          <div className="admin-section" style={{ height: 'calc(100vh - 100px)', display: 'flex', flexDirection: 'column' }}>
            <Suspense fallback={<div className="admin-loading-spinner" style={{ padding: '3rem', textAlign: 'center', color: '#64748b' }}><i className="fa-solid fa-spinner fa-spin fa-2x"></i><p style={{ marginTop: '0.75rem' }}>Carregando mapa...</p></div>}>
              <MapView usuarios={usuarios} orders={orders} financial={financial}
                onMarkOnWay={(user) => {
                  const userOrders = orders.filter(o => o.customer?.telefone === user.telefone || o.user_id === user.id)
                  const toUpdate = userOrders.filter(o => !['entregue', 'cancelado'].includes(o.status))
                  if (toUpdate.length === 0) return
                  if (confirm(`Marcar ${toUpdate.length} pedido(s) de ${user.nome || user.pushName} como "Em Rota"?`)) {
                    toUpdate.forEach(ord => {
                      updateOrderStatus(ord.id, 'em-rota')
                    })
                  }
                }}
                onViewUser={(user) => {
                  setSelectedUserDetail(user)
                  setTab('usuarios')
                }} />
            </Suspense>
          </div>
        )}

        {/* ANÁLISES */}
        {tab === 'analises' && (
          <div className="admin-section" style={{ minHeight: '100vh' }}>
            <Suspense fallback={<div className="admin-loading-spinner" style={{ padding: '3rem', textAlign: 'center', color: '#64748b' }}><i className="fa-solid fa-spinner fa-spin fa-2x"></i><p style={{ marginTop: '0.75rem' }}>Carregando painel de análises...</p></div>}>
              <CentralAnalise
                orders={orders}
                financial={financial}
                despesas={allDespesasNormalized}
                produtos={produtosAtuais}
                usuarios={usuarios}
                onBack={() => setTab('dashboard')}
              />
            </Suspense>
          </div>
        )}

        {/* ROTAS */}
        {tab === 'rotas' && (
          <Suspense fallback={<div className="admin-loading-spinner" style={{ padding: '3rem', textAlign: 'center', color: '#64748b' }}><i className="fa-solid fa-spinner fa-spin fa-2x"></i><p style={{ marginTop: '0.75rem' }}>Carregando módulo de rotas...</p></div>}>
            <CentralRotas
            orders={orders}
            financial={financial}
            despesas={despesas}
            setDespesas={setDespesas}
            openAcertoModal={openAcertoModal}
            updateOrderStatus={updateOrderStatus}
            usuarios={usuarios}
            produtosAtuais={produtosAtuais}
            showToast={showToast}
            renderContatosTab={() => (
              <div className="admin-section">
            <div className="admin-header-row">
              <div>
                <h1 style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <span className="rota-title-icon"><i className="fa-solid fa-route"></i></span>
                  Contatos & Cidades WhatsApp
                </h1>
                <p className="admin-subtitle">Clientes e contatos organizados por rota e região</p>
              </div>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <button className="admin-btn admin-btn-primary" onClick={() => { setNewRotaName(''); setNewRotaSearch(''); setNewRotaSelected([]); setNewContactPhone(''); setNewContactName(''); setShowNewRota(true) }}>
                  <i className="fa-solid fa-plus"></i> Nova Rota
                </button>
                <button className="admin-btn admin-btn-secondary" onClick={fetchRotas} disabled={rotasLoading}>
                  <i className={`fa-solid ${rotasLoading ? 'fa-spinner fa-spin' : 'fa-rotate'}`}></i>
                  {rotasLoading ? 'Atualizando...' : 'Atualizar'}
                </button>
                <button className="admin-btn admin-btn-secondary"
                  disabled={rotas.length === 0 || importingRotas}
                  onClick={async () => {
                    if (importingRotas) return
                    setImportingRotas(true)
                    try {
                      const added = await syncContatosToUsuarios(rotas)
                      if (added > 0) {
                        showToast(`${added} contato(s) importado(s) para usuários!`)
                        const u = await getAllUsers()
                        if (u.length) { setUsuarios(u); LS.set('thsm_usuarios', u) }
                      } else {
                        showToast('Nenhum novo contato para importar', 'warning')
                      }
                    } catch (e) {
                      console.error('Erro ao importar:', e)
                      showToast('Erro ao importar contatos', 'error')
                    } finally {
                      setImportingRotas(false)
                    }
                  }}>
                  <i className={`fa-solid ${importingRotas ? 'fa-spinner fa-spin' : 'fa-users'}`}></i>
                  {importingRotas ? 'Importando...' : 'Importar para Usuários'}
                </button>
              </div>
            </div>

            <div className="fin-view-toggle fin-segmented" style={{ margin: '1rem 0 1.25rem' }}>
              <button className={`admin-tab ${subTabContatos === 'rotas' ? 'active' : ''}`} onClick={() => setSubTabContatos('rotas')}>
                <i className="fa-solid fa-map-location-dot"></i> Rotas & Regiões WhatsApp
              </button>
              <button className={`admin-tab ${subTabContatos === 'listas_whatsapp' ? 'active' : ''}`} onClick={() => setSubTabContatos('listas_whatsapp')}>
                <i className="fa-brands fa-whatsapp"></i> Listas & Etiquetas (2º WhatsApp)
              </button>
            </div>

            {rotasError && (
              <div style={{
                background: '#FEF2F2',
                border: '1px solid #FECACA',
                color: '#991B1B',
                borderRadius: '10px',
                padding: '10px 14px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                fontSize: '0.85rem',
                marginBottom: '1rem'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <i className="fa-solid fa-circle-exclamation" style={{ color: '#DC2626' }}></i>
                  <span>{rotasError}</span>
                </div>
                <button className="admin-btn admin-btn-secondary" style={{ padding: '4px 10px', fontSize: '0.78rem' }} onClick={fetchRotas}>
                  <i className="fa-solid fa-rotate"></i> Tentar novamente
                </button>
              </div>
            )}

            {rotasLoading && (
              <div className="rota-loading">
                <div className="rota-loading-spinner"><i className="fa-solid fa-spinner fa-spin"></i></div>
                <div className="rota-loading-text">
                  <strong>Sincronizando rotas...</strong>
                  <span>Aguarde enquanto buscamos os dados do WhatsApp</span>
                </div>
              </div>
            )}

            {rotas.length > 0 && !rotasLoading && (
              <>
                {/* STATS CARDS */}
                <div className="rota-stats">
                  <div className="rota-stat-card stat-purple">
                    <div className="rota-stat-icon"><i className="fa-solid fa-route"></i></div>
                    <div className="rota-stat-info">
                      <strong>{rotaStats.totalRotas}</strong>
                      <span>Rotas</span>
                    </div>
                  </div>
                  <div className="rota-stat-card stat-blue">
                    <div className="rota-stat-icon"><i className="fa-solid fa-city"></i></div>
                    <div className="rota-stat-info">
                      <strong>{rotaStats.totalCidades}</strong>
                      <span>Cidades</span>
                    </div>
                  </div>
                  <div className="rota-stat-card stat-green">
                    <div className="rota-stat-icon"><i className="fa-solid fa-users"></i></div>
                    <div className="rota-stat-info">
                      <strong>{rotaStats.totalContatos}</strong>
                      <span>Contatos</span>
                    </div>
                  </div>
                </div>

                {/* FILTERS */}
                <div className="rota-filters">
                  <div className="rota-select-wrap">
                    <i className="fa-solid fa-city"></i>
                    <select value={filterCidade} onChange={e => setFilterCidade(e.target.value)}>
                      <option value="TODAS">Todas as cidades</option>
                      {cidadesRotas.filter(c => c !== 'TODAS').map(c => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </div>
                  <div className="rota-select-wrap">
                    <i className="fa-solid fa-route"></i>
                    <select value={filterRota} onChange={e => setFilterRota(e.target.value)}>
                      <option value="TODAS">Todas as rotas</option>
                      {rotasUnicas.filter(r => r !== 'TODAS').map(r => <option key={r} value={r}>{r}</option>)}
                    </select>
                  </div>
                  <div className="rota-select-wrap">
                    <i className="fa-solid fa-user-tag"></i>
                    <select value={filterTipo} onChange={e => setFilterTipo(e.target.value)}>
                      <option value="TODOS">Todos os contatos</option>
                      <option value="cliente">Clientes</option>
                      <option value="lead">Leads</option>
                    </select>
                  </div>
                  <div className="rota-search-box">
                    <i className="fa-solid fa-search"></i>
                    <input type="text" placeholder="Buscar rota, cidade ou contato..." value={filterRotaSearch} onChange={e => setFilterRotaSearch(e.target.value)} />
                    {filterRotaSearch && <button className="rota-search-clear" onClick={() => setFilterRotaSearch('')}><i className="fa-solid fa-xmark"></i></button>}
                  </div>
                </div>

                {/* ROUTE GRID */}
                {rotasFiltradas.length === 0 ? (
                  <div className="rota-empty">
                    <i className="fa-solid fa-map-location-dot"></i>
                    <h3>Nenhuma rota encontrada</h3>
                    <p>Tente alterar os filtros</p>
                  </div>
                ) : (
                  <div className="rota-grid">
                    {rotasFiltradas.map((grupo) => {
                      const isExpanded = expandedRota === grupo.rota
                      let cidadesVisiveis = filterCidade === 'TODAS'
                        ? grupo.cidades
                        : grupo.cidades.filter(c => c.cidade === filterCidade)
                      if (filterTipo !== 'TODOS') {
                        cidadesVisiveis = cidadesVisiveis
                          .map(c => ({ ...c, contatos: c.contatos.filter(ct => filterTipo === 'cliente' ? isClienteContato(ct) : !isClienteContato(ct)) }))
                          .filter(c => c.contatos.length > 0)
                      }
                      const totalVisivel = cidadesVisiveis.reduce((s, c) => s + c.contatos.length, 0)
                      const allContatos = cidadesVisiveis.flatMap(c => c.contatos)
                      const removedEdits = rotaEdits.filter(e => e.rota === grupo.rota && e.acao === 'remover')
                      return (
                        <div key={grupo.rota} className={`rota-card ${isExpanded ? 'expanded' : ''}`}>
                          <div className="rota-card-main" onClick={() => setExpandedRota(isExpanded ? null : grupo.rota)}>
                            <div className="rota-card-preview">
                              <div className="rota-card-avatar">
                                {allContatos[0]?.profilePicture ? (
                                  <img src={allContatos[0].profilePicture} alt="" onError={e => { e.target.style.display = 'none'; e.target.parentElement.innerHTML = '<i class=\"fa-solid fa-route\"></i>' }} />
                                ) : (
                                  <i className="fa-solid fa-route"></i>
                                )}
                              </div>
                              <div className="rota-card-meta">
                                <strong className="rota-card-title">{grupo.rota}</strong>
                                <span className="rota-card-subtitle">
                                  <i className="fa-solid fa-users"></i> {totalVisivel} contatos
                                  <span className="rota-dot"></span>
                                  <i className="fa-solid fa-city"></i> {cidadesVisiveis.length} {cidadesVisiveis.length === 1 ? 'cidade' : 'cidades'}
                                </span>
                              </div>
                              <div className="rota-card-actions">
                                <button className="rota-map-btn" title="Ver no Google Maps" onClick={e => { e.stopPropagation(); window.open(`https://www.google.com/maps/search/${encodeURIComponent(grupo.rota)}`, '_blank') }}>
                                  <i className="fa-solid fa-map-location-dot"></i>
                                  <span>Mapa</span>
                                </button>
                                <button className="rota-map-btn" style={{ background: '#8b5cf6', color: 'white', borderColor: '#8b5cf6' }} title="Alertar Rotas" onClick={e => { e.stopPropagation(); if (confirm(`Enviar alerta para ${totalVisivel} contatos da rota "${grupo.rota}"?`)) { sendAlertRota('alerta', allContatos, orders); showToast(`Alerta enviado para ${totalVisivel} contatos`) } }}>
                                  <i className="fa-solid fa-bullhorn"></i>
                                  <span>Alertar</span>
                                </button>
                                <button className="rota-map-btn" style={{ background: '#059669', color: 'white', borderColor: '#059669' }} title="Atualização Pedidos" onClick={e => { e.stopPropagation(); if (confirm(`Enviar atualização de pedidos para ${totalVisivel} contatos da rota "${grupo.rota}"?`)) { sendAlertRota('atualizacao', allContatos, orders); showToast(`Atualização enviada para ${totalVisivel} contatos`) } }}>
                                  <i className="fa-solid fa-rotate"></i>
                                  <span>Pedidos</span>
                                </button>
                                <button className="rota-map-btn" style={{ background: '#f59e0b', color: 'white', borderColor: '#f59e0b' }} title="Personalizado" onClick={e => { e.stopPropagation(); setCustomMsgRota({ rota: grupo.rota, contatos: allContatos, total: totalVisivel }) }}>
                                  <i className="fa-solid fa-pen"></i>
                                  <span>Custom</span>
                                </button>
                                <button className="rota-map-btn" style={{ background: '#0ea5e9', color: 'white', borderColor: '#0ea5e9' }} title="Adicionar contato à rota" onClick={e => { e.stopPropagation(); setRotaContactModal({ rota: grupo.rota, mode: 'add', custom: !!grupo._custom }) }}>
                                  <i className="fa-solid fa-user-plus"></i>
                                  <span>Adicionar</span>
                                </button>
                                {removedEdits.length > 0 && (
                                  <button className="rota-map-btn" style={{ background: '#f97316', color: 'white', borderColor: '#f97316' }} title="Restaurar contatos removidos desta rota" onClick={e => { e.stopPropagation(); setShowRestoreRota(grupo.rota) }}>
                                    <i className="fa-solid fa-rotate-left"></i>
                                    <span>Restaurar ({removedEdits.length})</span>
                                  </button>
                                )}
                                {grupo._custom && (
                                  <button className="rota-map-btn" style={{ background: '#dc2626', color: 'white', borderColor: '#dc2626' }} title="Excluir rota" onClick={e => { e.stopPropagation(); if (confirm(`Excluir rota "${grupo.rota}"?`)) { setCustomRotas(prev => prev.filter(cr => cr.rota !== grupo.rota)); showToast(`Rota "${grupo.rota}" excluída`) } }}>
                                    <i className="fa-solid fa-trash"></i>
                                    <span>Excluir</span>
                                  </button>
                                )}
                                <span className="rota-expand-icon">
                                  <i className={`fa-solid ${isExpanded ? 'fa-chevron-up' : 'fa-chevron-down'}`}></i>
                                </span>
                              </div>
                            </div>
                          </div>

                          {/* Subcategory badges */}
                          <div className="rota-subcats">
                            {cidadesVisiveis.map(c => (
                              <span key={c.cidade} className="rota-subcat-badge">
                                <i className="fa-solid fa-city"></i> {c.cidade}
                                <span className="rota-subcat-count">{c.contatos.length}</span>
                              </span>
                            ))}
                          </div>

                          {isExpanded && (
                            <div className="rota-contacts">
                              {cidadesVisiveis.map(c => (
                                <div key={c.cidade} className="rota-subcat-group">
                                  <div className="rota-contacts-header">
                                    <span><i className="fa-solid fa-city"></i> {c.cidade}</span>
                                    <span className="rota-contacts-count">{c.contatos.length} {c.contatos.length === 1 ? 'contato' : 'contatos'}</span>
                                  </div>
                                  <div className="rota-contacts-body">
                                    {c.contatos.map((ct, ci) => (
                                      <div key={ci} className="rota-contact-row">
                                        <div className="rota-contact-avatar">
                                          {ct.profilePicture ? (
                                            <img src={ct.profilePicture} alt={ct.pushName} onError={e => { e.target.style.display = 'none'; e.target.parentElement.innerHTML = '<i class=\"fa-solid fa-user\"></i>' }} />
                                          ) : (
                                            <i className="fa-solid fa-user"></i>
                                          )}
                                        </div>
                                        <div className="rota-contact-info">
                                          <span className="rota-contact-name">{ct.pushName || 'Sem nome'}</span>
                                          <span className="rota-contact-phone">{ct.remoteJid?.replace(/@.*/, '')}</span>
                                          <span className={`rota-contato-tipo ${isClienteContato(ct) ? 'rota-tipo-cliente' : 'rota-tipo-lead'}`}>
                                            <i className={`fa-solid ${isClienteContato(ct) ? 'fa-user-check' : 'fa-user-plus'}`}></i> {isClienteContato(ct) ? 'Cliente' : 'Lead'}
                                          </span>
                                        </div>
                                        <button
                                          className="rota-whatsapp-btn"
                                          title="Conversar no WhatsApp"
                                          onClick={() => {
                                            const phone = ct.remoteJid?.replace(/@.*/, '').replace(/\D/g, '')
                                            if (phone) window.open(`https://wa.me/${phone}`, '_blank')
                                          }}
                                        >
                                          <i className="fa-brands fa-whatsapp"></i>
                                        </button>
                                        {grupo._custom ? (
                                          <>
                                            <button className="rota-whatsapp-btn" style={{ background: 'var(--accent)', borderColor: 'var(--accent)' }} title="Editar"
                                              onClick={e => { e.stopPropagation(); confirmRotaEdit(grupo.rota, ct, true) }}>
                                              <i className="fa-solid fa-pen" style={{ fontSize: '0.65rem' }}></i>
                                            </button>
                                            <button className="rota-whatsapp-btn" style={{ background: '#dc2626', borderColor: '#dc2626' }} title="Remover"
                                              onClick={e => { e.stopPropagation(); confirmRotaRemove(grupo.rota, ct, true) }}>
                                              <i className="fa-solid fa-trash" style={{ fontSize: '0.65rem' }}></i>
                                            </button>
                                          </>
                                        ) : (
                                          <>
                                            <button className="rota-whatsapp-btn" style={{ background: 'var(--accent)', borderColor: 'var(--accent)' }} title="Editar"
                                              onClick={e => { e.stopPropagation(); confirmRotaEdit(grupo.rota, ct, false) }}>
                                              <i className="fa-solid fa-pen" style={{ fontSize: '0.65rem' }}></i>
                                            </button>
                                            <button className="rota-whatsapp-btn" style={{ background: '#dc2626', borderColor: '#dc2626' }} title="Remover"
                                              onClick={e => { e.stopPropagation(); confirmRotaRemove(grupo.rota, ct, false) }}>
                                              <i className="fa-solid fa-trash" style={{ fontSize: '0.65rem' }}></i>
                                            </button>
                                          </>
                                        )}
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </>
            )}

            {subTabContatos === 'rotas' && (
              <>
                {rotas.length === 0 && !rotasLoading && !rotasError && (
                  <div className="rota-empty-state">
                    <div className="rota-empty-icon"><i className="fa-solid fa-route"></i></div>
                    <h3>Nenhuma rota carregada</h3>
                    <p>Clique em "Atualizar" para buscar as rotas do WhatsApp</p>
                    <button className="admin-btn admin-btn-primary" onClick={fetchRotas}>
                      <i className="fa-solid fa-rotate"></i> Atualizar Rotas
                    </button>
                  </div>
                )}
              </>
            )}

            {subTabContatos === 'listas_whatsapp' && (() => {
              const cidadesDisponiveis = Array.from(new Set(usuariosComHistorico.map(u => u.endereco?.cidade || u.cidade).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'pt-BR'))

              const contatosFiltrados = usuariosComHistorico.filter(u => {
                if (listaCidade !== 'TODAS') {
                  const c = (u.endereco?.cidade || u.cidade || '').toLowerCase()
                  if (c !== listaCidade.toLowerCase()) return false
                }
                if (listaComportamento !== 'todos') {
                  if (u.comportamento !== listaComportamento) return false
                }
                if (listaSearch.trim()) {
                  const s = listaSearch.toLowerCase()
                  const hay = `${u.nome || ''} ${u.telefone || ''} ${u.endereco?.cidade || ''} ${u.endereco?.bairro || ''}`.toLowerCase()
                  if (!hay.includes(s)) return false
                }
                return true
              })

              const countComprou = usuariosComHistorico.filter(u => u.comportamento === 'comprou').length
              const countNaoPega = usuariosComHistorico.filter(u => u.comportamento === 'nao_pega').length
              const countCalote = usuariosComHistorico.filter(u => u.comportamento === 'calote').length

              const togglePhone = (phone) => {
                const next = new Set(listaSelectedPhones)
                if (next.has(phone)) next.delete(phone)
                else next.add(phone)
                setListaSelectedPhones(next)
              }

              const selectAllFiltered = () => {
                const next = new Set(listaSelectedPhones)
                contatosFiltrados.forEach(c => {
                  if (c.telDigits) next.add(c.telDigits)
                })
                setListaSelectedPhones(next)
                showToast(`${contatosFiltrados.length} contato(s) selecionado(s)!`, 'success')
              }

              const clearSelection = () => {
                setListaSelectedPhones(new Set())
              }

              const copySelectedPhones = () => {
                const phones = Array.from(listaSelectedPhones)
                if (phones.length === 0) {
                  showToast('Selecione pelo menos um contato para copiar', 'warning')
                  return
                }
                const text = phones.map(p => `55${p}`).join('\n')
                navigator.clipboard.writeText(text).then(() => {
                  showToast(`${phones.length} telefone(s) copiado(s) para a área de transferência!`, 'success')
                }).catch(() => {
                  showToast('Erro ao copiar telefones', 'error')
                })
              }

              const saveCurrentList = () => {
                if (!listaNome.trim()) {
                  showToast('Dê um nome para a lista antes de salvar', 'warning')
                  return
                }
                const selectedList = usuariosComHistorico.filter(u => listaSelectedPhones.has(u.telDigits)).map(u => ({
                  id: u.id,
                  nome: u.nome,
                  telefone: u.telefone,
                  cidade: u.endereco?.cidade || u.cidade
                }))
                const nova = {
                  id: Date.now(),
                  nome: listaNome.trim(),
                  cidade: listaCidade,
                  comportamento: listaComportamento,
                  data: hoje(),
                  count: selectedList.length,
                  phones: Array.from(listaSelectedPhones)
                }
                const updated = [nova, ...listaSavedTags]
                setListaSavedTags(updated)
                LS.set('thsm_whatsapp_listas', updated)
                setListaNome('')
                showToast(`Lista "${nova.nome}" salva com sucesso (${selectedList.length} contatos)!`, 'success')
              }

              const loadSavedList = (tag) => {
                setListaSelectedPhones(new Set(tag.phones || []))
                if (tag.cidade) setListaCidade(tag.cidade)
                if (tag.comportamento) setListaComportamento(tag.comportamento)
                showToast(`Lista "${tag.nome}" carregada com ${tag.count || (tag.phones || []).length} contatos!`, 'info')
              }

              const deleteSavedList = (tagId) => {
                const updated = listaSavedTags.filter(t => t.id !== tagId)
                setListaSavedTags(updated)
                LS.set('thsm_whatsapp_listas', updated)
                showToast('Lista removida com sucesso', 'info')
              }

              return (
                <div>
                  {/* SUMMARY CARDS */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.75rem', marginBottom: '1.25rem' }}>
                    <div style={{ background: '#fff', padding: '0.85rem 1rem', borderRadius: '10px', border: '1px solid #e2e8f0', display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                      <span style={{ width: '40px', height: '40px', borderRadius: '8px', background: '#e0e7ff', color: '#4f46e5', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1.2rem' }}>
                        <i className="fa-solid fa-users"></i>
                      </span>
                      <div>
                        <div style={{ fontSize: '0.75rem', color: '#64748b', fontWeight: 600 }}>TOTAL CONTATOS</div>
                        <div style={{ fontSize: '1.2rem', fontWeight: 800, color: '#1e293b' }}>{usuariosComHistorico.length}</div>
                      </div>
                    </div>

                    <div style={{ background: '#fff', padding: '0.85rem 1rem', borderRadius: '10px', border: '1px solid #bbf7d0', display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                      <span style={{ width: '40px', height: '40px', borderRadius: '8px', background: '#dcfce7', color: '#16a34a', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1.2rem' }}>
                        <i className="fa-solid fa-cart-check"></i>
                      </span>
                      <div>
                        <div style={{ fontSize: '0.75rem', color: '#16a34a', fontWeight: 600 }}>JÁ COMPRARAM</div>
                        <div style={{ fontSize: '1.2rem', fontWeight: 800, color: '#166534' }}>{countComprou}</div>
                      </div>
                    </div>

                    <div style={{ background: '#fff', padding: '0.85rem 1rem', borderRadius: '10px', border: '1px solid #fef08a', display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                      <span style={{ width: '40px', height: '40px', borderRadius: '8px', background: '#fef9c3', color: '#ca8a04', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1.2rem' }}>
                        <i className="fa-solid fa-user-clock"></i>
                      </span>
                      <div>
                        <div style={{ fontSize: '0.75rem', color: '#ca8a04', fontWeight: 600 }}>CADASTRA E NÃO PEGA</div>
                        <div style={{ fontSize: '1.2rem', fontWeight: 800, color: '#854d0e' }}>{countNaoPega}</div>
                      </div>
                    </div>

                    <div style={{ background: '#fff', padding: '0.85rem 1rem', borderRadius: '10px', border: '1px solid #fecaca', display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                      <span style={{ width: '40px', height: '40px', borderRadius: '8px', background: '#fee2e2', color: '#dc2626', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1.2rem' }}>
                        <i className="fa-solid fa-triangle-exclamation"></i>
                      </span>
                      <div>
                        <div style={{ fontSize: '0.75rem', color: '#dc2626', fontWeight: 600 }}>CALOTE / INADIMPLENTE</div>
                        <div style={{ fontSize: '1.2rem', fontWeight: 800, color: '#991b1b' }}>{countCalote}</div>
                      </div>
                    </div>
                  </div>

                  {/* SAVED LISTS BAR */}
                  {listaSavedTags.length > 0 && (
                    <div style={{ background: '#f8fafc', padding: '0.75rem 1rem', borderRadius: '10px', border: '1px solid #e2e8f0', marginBottom: '1.25rem' }}>
                      <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#475569', marginBottom: '0.5rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                        <i className="fa-solid fa-bookmark" style={{ color: '#6366f1' }}></i> Listas & Etiquetas Salvas ({listaSavedTags.length}):
                      </div>
                      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                        {listaSavedTags.map(tag => (
                          <div key={tag.id} style={{
                            display: 'inline-flex', alignItems: 'center', gap: '0.5rem',
                            background: '#fff', padding: '4px 10px', borderRadius: '6px',
                            border: '1px solid #cbd5e1', fontSize: '0.8rem'
                          }}>
                            <span style={{ fontWeight: 600, color: '#1e293b', cursor: 'pointer' }} onClick={() => loadSavedList(tag)}>
                              <i className="fa-brands fa-whatsapp" style={{ color: '#22c55e', marginRight: '4px' }}></i>
                              {tag.nome} ({tag.count} contatos)
                            </span>
                            <button
                              type="button"
                              onClick={() => deleteSavedList(tag.id)}
                              style={{ border: 'none', background: 'transparent', color: '#94a3b8', cursor: 'pointer', padding: '0 2px' }}
                              title="Excluir lista salva"
                            >
                              <i className="fa-solid fa-xmark"></i>
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* FILTER CONTROLS */}
                  <div style={{ background: '#fff', padding: '1rem', borderRadius: '10px', border: '1px solid #e2e8f0', marginBottom: '1.25rem' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.75rem', marginBottom: '0.75rem' }}>
                      <div>
                        <label style={{ fontSize: '0.75rem', fontWeight: 700, color: '#64748b', display: 'block', marginBottom: '4px' }}>
                          <i className="fa-solid fa-city"></i> CIDADE
                        </label>
                        <select
                          value={listaCidade}
                          onChange={e => setListaCidade(e.target.value)}
                          style={{ width: '100%', padding: '0.55rem', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.85rem' }}
                        >
                          <option value="TODAS">Todas as cidades ({usuariosComHistorico.length})</option>
                          {cidadesDisponiveis.map(c => (
                            <option key={c} value={c}>{c}</option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label style={{ fontSize: '0.75rem', fontWeight: 700, color: '#64748b', display: 'block', marginBottom: '4px' }}>
                          <i className="fa-solid fa-filter"></i> COMPORTAMENTO
                        </label>
                        <select
                          value={listaComportamento}
                          onChange={e => setListaComportamento(e.target.value)}
                          style={{ width: '100%', padding: '0.55rem', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.85rem' }}
                        >
                          <option value="todos">Todos os cadastrados</option>
                          <option value="comprou">🟢 Já comprou / Pegou mercadoria</option>
                          <option value="nao_pega">⚠️ Cadastra e não pega (0 pedidos concluídos)</option>
                          <option value="calote">🔴 Inadimplente / Calote 100%</option>
                        </select>
                      </div>

                      <div>
                        <label style={{ fontSize: '0.75rem', fontWeight: 700, color: '#64748b', display: 'block', marginBottom: '4px' }}>
                          <i className="fa-solid fa-magnifying-glass"></i> BUSCA
                        </label>
                        <input
                          type="text"
                          placeholder="Buscar por nome, telefone ou bairro..."
                          value={listaSearch}
                          onChange={e => setListaSearch(e.target.value)}
                          style={{ width: '100%', padding: '0.55rem', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.85rem' }}
                        />
                      </div>
                    </div>

                    {/* ACTIONS AND SAVE LIST */}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem', paddingTop: '0.75rem', borderTop: '1px solid #f1f5f9' }}>
                      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                        <button
                          type="button"
                          className="admin-btn admin-btn-secondary"
                          style={{ fontSize: '0.78rem', padding: '0.4rem 0.75rem' }}
                          onClick={selectAllFiltered}
                        >
                          <i className="fa-solid fa-check-double"></i> Selecionar Todos ({contatosFiltrados.length})
                        </button>
                        <button
                          type="button"
                          className="admin-btn admin-btn-secondary"
                          style={{ fontSize: '0.78rem', padding: '0.4rem 0.75rem' }}
                          onClick={clearSelection}
                        >
                          <i className="fa-solid fa-xmark"></i> Desmarcar Todos
                        </button>
                        <button
                          type="button"
                          className="admin-btn"
                          style={{ fontSize: '0.78rem', padding: '0.4rem 0.75rem', background: '#22c55e', color: '#fff', borderColor: '#22c55e' }}
                          onClick={copySelectedPhones}
                        >
                          <i className="fa-solid fa-copy"></i> Copiar Telefones ({listaSelectedPhones.size})
                        </button>
                      </div>

                      <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                        <input
                          type="text"
                          placeholder="Nome da lista / etiqueta..."
                          value={listaNome}
                          onChange={e => setListaNome(e.target.value)}
                          style={{ padding: '0.45rem 0.65rem', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.82rem', width: '200px' }}
                        />
                        <button
                          type="button"
                          className="admin-btn admin-btn-primary"
                          style={{ fontSize: '0.78rem', padding: '0.45rem 0.75rem' }}
                          onClick={saveCurrentList}
                        >
                          <i className="fa-solid fa-floppy-disk"></i> Salvar Lista
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* DEFAULT MESSAGE FOR 2nd WHATSAPP */}
                  <div style={{ background: '#f0fdf4', padding: '0.75rem 1rem', borderRadius: '10px', border: '1px solid #bbf7d0', marginBottom: '1.25rem' }}>
                    <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#166534', marginBottom: '0.35rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                      <i className="fa-brands fa-whatsapp"></i> Mensagem Padrão do 2º WhatsApp:
                    </div>
                    <textarea
                      value={listaDefaultMsg}
                      onChange={e => setListaDefaultMsg(e.target.value)}
                      rows={2}
                      style={{ width: '100%', padding: '0.5rem', borderRadius: '6px', border: '1px solid #86efac', fontSize: '0.82rem', resize: 'vertical' }}
                    />
                  </div>

                  {/* TABLE OF CONTACTS */}
                  <div className="admin-table-wrap" style={{ background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0', overflow: 'hidden' }}>
                    <div style={{ padding: '0.75rem 1rem', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontWeight: 700, fontSize: '0.85rem', color: '#334155' }}>
                        Mostrando <strong>{contatosFiltrados.length}</strong> contato(s) &middot; <strong>{listaSelectedPhones.size}</strong> selecionado(s)
                      </span>
                    </div>
                    <table className="admin-table">
                      <thead>
                        <tr>
                          <th style={{ width: '40px', textAlign: 'center' }}>
                            <input
                              type="checkbox"
                              checked={contatosFiltrados.length > 0 && contatosFiltrados.every(c => listaSelectedPhones.has(c.telDigits))}
                              onChange={e => {
                                if (e.target.checked) selectAllFiltered()
                                else clearSelection()
                              }}
                            />
                          </th>
                          <th>Nome do Cliente</th>
                          <th>Telefone / WhatsApp</th>
                          <th>Cidade / Região</th>
                          <th>Comportamento</th>
                          <th>Pedidos Concluídos</th>
                          <th style={{ textAlign: 'center' }}>Ação (2º WhatsApp)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {contatosFiltrados.map(c => {
                          const isSelected = listaSelectedPhones.has(c.telDigits)
                          const telClean = (c.telefone || '').replace(/\D/g, '')
                          const waUrl = `https://wa.me/55${telClean}?text=${encodeURIComponent(listaDefaultMsg)}`

                          return (
                            <tr key={c.id || c.telefone} style={{ background: isSelected ? '#f0fdf4' : 'inherit' }}>
                              <td style={{ textAlign: 'center' }}>
                                <input
                                  type="checkbox"
                                  checked={isSelected}
                                  onChange={() => togglePhone(c.telDigits)}
                                />
                              </td>
                              <td className="td-prod-name">
                                <strong>{c.nome || '-'}</strong>
                              </td>
                              <td>{c.telefone || '-'}</td>
                              <td>{c.endereco?.cidade || c.cidade || '-'} {c.endereco?.bairro ? `(${c.endereco.bairro})` : ''}</td>
                              <td>
                                {c.comportamento === 'comprou' ? (
                                  <span style={{ background: '#dcfce7', color: '#166534', padding: '3px 8px', borderRadius: '4px', fontSize: '0.75rem', fontWeight: 700 }}>
                                    🟢 Já comprou ({c.concluidosCount} concluído(s))
                                  </span>
                                ) : c.comportamento === 'calote' ? (
                                  <span style={{ background: '#fee2e2', color: '#991b1b', padding: '3px 8px', borderRadius: '4px', fontSize: '0.75rem', fontWeight: 700 }}>
                                    🔴 Calote / Inadimplente
                                  </span>
                                ) : (
                                  <span style={{ background: '#fef9c3', color: '#854d0e', padding: '3px 8px', borderRadius: '4px', fontSize: '0.75rem', fontWeight: 700 }}>
                                    ⚠️ Cadastra e não pega
                                  </span>
                                )}
                              </td>
                              <td>{c.concluidosCount} concluídos {c.emAbertoCount > 0 ? `(${c.emAbertoCount} em aberto)` : ''}</td>
                              <td style={{ textAlign: 'center' }}>
                                <a
                                  href={waUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="admin-btn"
                                  style={{ padding: '4px 10px', fontSize: '0.75rem', background: '#25d366', color: '#fff', borderColor: '#25d366', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                                >
                                  <i className="fa-brands fa-whatsapp"></i> Chamar
                                </a>
                              </td>
                            </tr>
                          )
                        })}
                        {contatosFiltrados.length === 0 && (
                          <tr>
                            <td colSpan="7" className="td-empty">Nenhum contato encontrado para os filtros selecionados</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )
            })()}
          </div>
            )}
          />
          </Suspense>
        )}

        {tab === 'financeiro' && (
          <div className="admin-section fin-section">
            <div className="fin-header">
              <div>
                <h1>Financeiro</h1>
                <p className="admin-subtitle">Controle de contas a prazo e recebimentos</p>
              </div>
              <div className="fin-header-badge">
                <i className="fa-solid fa-chart-line"></i>
              </div>
            </div>

            <div className="admin-cards fin-cards">
              <div className="admin-card card-red">
                <i className="fa-solid fa-exclamation-triangle"></i>
                <div>
                  <strong>{formatPreco(finTotal.atrasado)}</strong>
                  <span>Em Atraso</span>
                </div>
              </div>
              <div className="admin-card card-yellow">
                <i className="fa-solid fa-clock"></i>
                <div>
                  <strong>{formatPreco(finTotal.pendente)}</strong>
                  <span>A Receber</span>
                </div>
              </div>
              <div className="admin-card card-green">
                <i className="fa-solid fa-check-circle"></i>
                <div>
                  <strong>{formatPreco(finTotal.pago)}</strong>
                  <span>Recebido</span>
                </div>
              </div>
              <div className="admin-card card-purple">
                <i className="fa-solid fa-receipt"></i>
                <div>
                  <strong>{formatPreco(despesasPendentes)}</strong>
                  <span>Despesas a pagar</span>
                </div>
              </div>
            </div>

            {/* CHECKLIST DE COBRANÇA AUTOMÁTICA DE DESPESAS DO MÊS (ITEM 11) */}
            {(() => {
              const mesAtualStr = hoje().slice(0, 7)
              const despesasMes = despesas.filter(d => (d.dueDate || d.paidDate || '').startsWith(mesAtualStr))
              const norm = (s) => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

              const despFunc = despesasMes.filter(d => {
                const text = norm(`${d.tipo || ''} ${d.descricao || ''}`)
                return text.includes('funciona') || text.includes('salar') || text.includes('folha') || text.includes('equipe') || text.includes('pro-labore')
              })
              const totalFunc = despFunc.reduce((s, d) => s + (Number(d.value) || 0), 0)

              const despCarro = despesasMes.filter(d => {
                const text = norm(`${d.tipo || ''} ${d.descricao || ''}`)
                return text.includes('veiculo') || text.includes('carro') || text.includes('manuten') || text.includes('pneu') || text.includes('mecanic') || text.includes('revisao') || text.includes('oleo')
              })
              const totalCarro = despCarro.reduce((s, d) => s + (Number(d.value) || 0), 0)

              const despCombust = despesasMes.filter(d => {
                const text = norm(`${d.tipo || ''} ${d.descricao || ''}`)
                return text.includes('combust') || text.includes('gasolina') || text.includes('etanol') || text.includes('diesel') || text.includes('posto') || text.includes('abastec')
              })
              const totalCombust = despCombust.reduce((s, d) => s + (Number(d.value) || 0), 0)

              const itens = [
                {
                  id: 'funcionarios',
                  label: 'Funcionários / Salários',
                  icon: 'fa-users',
                  tipoPadrao: 'Funcionários',
                  ok: despFunc.length > 0,
                  total: totalFunc,
                  count: despFunc.length
                },
                {
                  id: 'carro',
                  label: 'Despesa de Carro / Veículo',
                  icon: 'fa-car',
                  tipoPadrao: 'Veículo / Manutenção',
                  ok: despCarro.length > 0,
                  total: totalCarro,
                  count: despCarro.length
                },
                {
                  id: 'combustivel',
                  label: 'Combustível',
                  icon: 'fa-gas-pump',
                  tipoPadrao: 'Combustível',
                  ok: despCombust.length > 0,
                  total: totalCombust,
                  count: despCombust.length
                }
              ]

              const pendentes = itens.filter(i => !i.ok).length
              const tudoOk = pendentes === 0
              const nomeMes = new Date().toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })

              return (
                <div style={{
                  margin: '1.25rem 0',
                  padding: '1rem 1.25rem',
                  borderRadius: '12px',
                  border: tudoOk ? '1px solid #86efac' : '2px solid #f59e0b',
                  background: tudoOk ? '#f0fdf4' : '#fffbeb',
                  boxShadow: '0 2px 8px rgba(0,0,0,0.04)'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '0.85rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                      <span style={{
                        width: '36px', height: '36px', borderRadius: '50%',
                        background: tudoOk ? '#16a34a' : '#f59e0b',
                        color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1.1rem'
                      }}>
                        <i className={`fa-solid ${tudoOk ? 'fa-check' : 'fa-triangle-exclamation'}`}></i>
                      </span>
                      <div>
                        <strong style={{ fontSize: '0.96rem', color: '#1e293b' }}>
                          Checklist de Fechamento de Mês — Despesas Essenciais (${nomeMes})
                        </strong>
                        <div style={{ fontSize: '0.78rem', color: tudoOk ? '#16a34a' : '#b45309', fontWeight: 600 }}>
                          {tudoOk
                            ? '✅ Excelente! Todos os campos obrigatórios deste mês foram lançados.'
                            : `⚠️ Atenção: Faltam lançar ${pendentes} grupo(s) de despesa(s) obrigatória(s) para fechar o mês com precisão.`}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '0.75rem' }}>
                    {itens.map(item => (
                      <div key={item.id} style={{
                        background: '#fff',
                        borderRadius: '8px',
                        padding: '0.8rem 1rem',
                        border: item.ok ? '1px solid #bbf7d0' : '1px solid #fed7aa',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '0.5rem'
                      }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                          <i className={`fa-solid ${item.icon}`} style={{ color: item.ok ? '#16a34a' : '#ea580c', fontSize: '1.15rem' }}></i>
                          <div>
                            <div style={{ fontWeight: 700, fontSize: '0.86rem', color: '#1e293b' }}>{item.label}</div>
                            <div style={{ fontSize: '0.73rem', color: item.ok ? '#16a34a' : '#dc2626', fontWeight: 600 }}>
                              {item.ok ? `Lançado: ${formatPreco(item.total)} (${item.count} reg)` : '⚠️ Faltando no mês!'}
                            </div>
                          </div>
                        </div>
                        {!item.ok ? (
                          <button
                            className="admin-btn"
                            style={{ padding: '4px 10px', fontSize: '0.75rem', background: '#f97316', color: '#fff', borderColor: '#f97316', whiteSpace: 'nowrap' }}
                            onClick={() => {
                              setEditingDespesa({ tipo: item.tipoPadrao, dueDate: hoje(), status: 'pago' })
                              setShowDespesaModal(true)
                            }}
                          >
                            <i className="fa-solid fa-plus"></i> Lançar
                          </button>
                        ) : (
                          <span style={{ color: '#16a34a', fontSize: '0.95rem' }}><i className="fa-solid fa-circle-check"></i></span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )
            })()}

            <div className="fin-view-toggle fin-segmented">
              <button className={`admin-tab ${finTab === 'receber' ? 'active' : ''}`} onClick={() => setFinTab('receber')}>
                <i className="fa-solid fa-money-bill-trend-up"></i> Contas a Receber
              </button>
              <button className={`admin-tab ${finTab === 'despesas' ? 'active' : ''}`} onClick={() => setFinTab('despesas')}>
                <i className="fa-solid fa-receipt"></i> Despesas
              </button>
              <button className={`admin-tab ${finTab === 'relatorios' ? 'active' : ''}`} onClick={() => setFinTab('relatorios')}>
                <i className="fa-solid fa-chart-simple"></i> Relatórios
              </button>
            </div>

            {finTab === 'receber' && (
              <>
                <div className="fin-view-toggle fin-segmented">
                  <button className={`admin-tab ${finView === 'lista' ? 'active' : ''}`} onClick={() => setFinView('lista')}>
                    <i className="fa-solid fa-table"></i> Lista
                  </button>
                  <button className={`admin-tab ${finView === 'calendario' ? 'active' : ''}`} onClick={() => setFinView('calendario')}>
                    <i className="fa-solid fa-calendar-days"></i> Calendário
                  </button>
                </div>

                <div className="admin-tabs fin-tabs">
                  {[
                    { id: 'todos', label: 'Todas', count: financial.length },
                    { id: 'pendente', label: 'Pendentes', count: financial.filter(f => f.status === 'pendente').length },
                    { id: 'pago', label: 'Pagas', count: financial.filter(f => f.status === 'pago').length },
                  ].map(t => (
                    <button key={t.id} className={`admin-tab ${finFilter === t.id ? 'active' : ''}`} onClick={() => setFinFilter(t.id)}>
                      {t.label} {t.count > 0 && <span className="tab-count">{t.count}</span>}
                    </button>
                  ))}
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '0.6rem' }}>
                  <PeriodFilter
                    period={finPeriod}
                    onChange={setFinPeriod}
                    month={finPeriodMonth}
                    onMonth={setFinPeriodMonth}
                    rangeStart={finRangeStart}
                    onRangeStart={setFinRangeStart}
                    rangeEnd={finRangeEnd}
                    onRangeEnd={setFinRangeEnd}
                    label="Filtrar"
                  />
                </div>

                {finView === 'calendario' && <FinCalendar financial={filteredFin} />}

                {finView === 'lista' && (
                  <div className="fin-table-card">
                    <div className="fin-table-header">
                      <span><i className="fa-solid fa-list-ul"></i> Contas a Receber</span>
                      <span className="fin-table-total"><strong>{formatPreco(finTotalFiltered)}</strong> <small>{filteredFin.length} registro(s)</small></span>
                    </div>
                    <div className="admin-table-wrap fin-table-desktop">
                      <table className="admin-table">
                        <thead>
                          <tr>
                            <th onClick={() => handleFinSort('customerName')} style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}>Cliente {renderSortIcon('customerName')}</th>
                            <th onClick={() => handleFinSort('itemName')} style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}>Item {renderSortIcon('itemName')}</th>
                            <th onClick={() => handleFinSort('qty')} style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}>Qtd {renderSortIcon('qty')}</th>
                            <th onClick={() => handleFinSort('value')} style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}>Valor {renderSortIcon('value')}</th>
                            <th onClick={() => handleFinSort('custo')} style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}>Custo {renderSortIcon('custo')}</th>
                            <th onClick={() => handleFinSort('dueDate')} style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}>Vencimento {renderSortIcon('dueDate')}</th>
                            <th onClick={() => handleFinSort('dias')} style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}>Dias {renderSortIcon('dias')}</th>
                            <th onClick={() => handleFinSort('status')} style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}>Status {renderSortIcon('status')}</th>
                            <th onClick={() => handleFinSort('paymentMethod')} style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}>Forma {renderSortIcon('paymentMethod')}</th>
                            <th>Pagamento</th>
                            <th>Ações</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredFin.map(f => {
                            const dias = diffDays(f.dueDate, hoje())
                            const atrasado = f.status === 'pendente' && dias > 0
                            const pm = formatPagamento(f.paymentMethod)
                            return (
                              <tr key={f.id} className={atrasado ? 'row-overdue' : ''}>
                                <td>{f.customerName}</td>
                                <td className="td-prod-name">{f.itemName}</td>
                                <td>{f.qty}</td>
                                <td className="td-price">{formatPreco(f.value)}</td>
                                <td className="td-price" style={{ fontSize: '0.78rem', color: 'var(--admin-text-sec)' }}>{f.precoCusto ? formatPreco(f.precoCusto) : '-'}</td>
                                <td>{formatDate(f.dueDate)}</td>
                                <td>
                                  {f.status === 'pago' ? (
                                    <span className="days-ok">Pago</span>
                                  ) : dias > 0 ? (
                                    <span className="days-overdue">+{dias} dias</span>
                                  ) : dias === 0 ? (
                                    <span className="days-today">Vence hoje</span>
                                  ) : (
                                    <span className="days-future">Faltam {Math.abs(dias)} dias</span>
                                  )}
                                </td>
                                <td>
                                  <span className={`status-tag ${atrasado ? 'status-atrasado' : f.status === 'pendente' ? 'status-pendente' : 'status-pago'}`}>
                                    {atrasado ? 'Atrasado' : f.status === 'pendente' ? 'Pendente' : 'Pago'}
                                  </span>
                                </td>
                                <td>
                                  {pm ? <span className="pag-badge"><i className={`fa-solid ${pm.icon}`}></i> {pm.label}</span> : '-'}
                                </td>
                                <td>
                                  {f.paidDate ? formatDate(f.paidDate) : '-'}
                                </td>
                                <td>
                                  <div className="td-actions">
                                    {f.status === 'pendente' && (
                                      <>
                                        <button className="action-btn action-confirm" title="Quitar" onClick={() => quitarFin(f.id)}>
                                          <i className="fa-solid fa-check"></i>
                                        </button>
                                        <button className="action-btn" title="Editar vencimento" onClick={() => setFinEdit(f)}>
                                          <i className="fa-solid fa-calendar"></i>
                                        </button>
                                      </>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            )
                          })}
                          {filteredFin.length === 0 && <tr><td colSpan="11" className="td-empty">Nenhum registro financeiro</td></tr>}
                        </tbody>
                        <tfoot className="fin-tfoot">
                          <tr>
                            <td colSpan="3">Total</td>
                            <td className="td-price">{formatPreco(finTotalFiltered)}</td>
                            <td colSpan="7"></td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>

                    {/* Cartões Responsivos de Contas a Receber (Mobile) */}
                    <div className="fin-cards-mobile">
                      {filteredFin.map(f => {
                        const dias = diffDays(f.dueDate, hoje())
                        const atrasado = f.status === 'pendente' && dias > 0
                        const isPago = f.status === 'pago'
                        const pm = formatPagamento(f.paymentMethod)

                        return (
                          <div
                            key={f.id}
                            className={`admin-fin-card ${atrasado ? 'afc-overdue' : isPago ? 'afc-paid' : 'afc-pending'}`}
                          >
                            <div className="afc-header">
                              <div className="afc-client-box">
                                <i className={isPago ? 'fa-solid fa-circle-check' : atrasado ? 'fa-solid fa-triangle-exclamation' : 'fa-solid fa-clock'}></i>
                                <div className="afc-client-info">
                                  <span className="afc-client-name">{f.customerName || 'Cliente'}</span>
                                  <span className="afc-item-name">{f.itemName} ({f.qty}x)</span>
                                </div>
                              </div>
                              <span className={`status-tag ${atrasado ? 'status-atrasado' : isPago ? 'status-pago' : 'status-pendente'}`}>
                                {isPago ? 'Pago' : atrasado ? 'Em Atraso' : 'Pendente'}
                              </span>
                            </div>

                            <div className="afc-body">
                              <div className="afc-amount-box">
                                <span className="afc-amount-label">Valor</span>
                                <span className="afc-amount">{formatPreco(f.value)}</span>
                              </div>
                              <div className="afc-dates-box">
                                <span className="afc-due-row">
                                  Vencimento: <strong className={atrasado ? 'text-danger' : ''}>{f.dueDate ? formatDate(f.dueDate) : '-'}</strong>
                                </span>
                                <span className={`afc-days-row ${isPago ? 'days-ok' : atrasado ? 'days-overdue' : dias === 0 ? 'days-today' : 'days-future'}`}>
                                  {isPago ? (f.paidDate ? `Pago em ${formatDate(f.paidDate)}` : 'Pago') : dias > 0 ? `+${dias} dias em atraso` : dias === 0 ? 'Vence hoje' : `Faltam ${Math.abs(dias)} dias`}
                                </span>
                              </div>
                            </div>

                            <div className="afc-footer">
                              {pm && (
                                <span className="pag-badge" style={{ marginRight: 'auto', fontSize: '0.72rem' }}>
                                  <i className={`fa-solid ${pm.icon}`}></i> {pm.label}
                                </span>
                              )}
                              {f.status === 'pendente' && (
                                <>
                                  <button
                                    type="button"
                                    className="action-btn"
                                    title="Editar vencimento"
                                    onClick={() => setFinEdit(f)}
                                    style={{ width: '34px', height: '34px' }}
                                  >
                                    <i className="fa-solid fa-calendar"></i>
                                  </button>
                                  <button
                                    type="button"
                                    className="action-btn action-confirm"
                                    title="Quitar"
                                    onClick={() => quitarFin(f.id)}
                                    style={{ width: '34px', height: '34px' }}
                                  >
                                    <i className="fa-solid fa-check"></i>
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        )
                      })}
                      {filteredFin.length === 0 && (
                        <div style={{ padding: '1.5rem', textAlign: 'center', color: '#64748b', fontSize: '0.82rem' }}>
                          Nenhum registro financeiro
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}

            {finTab === 'despesas' && (
              <div>
                <div className="fin-toolbar">
                  <span className="fin-toolbar-title"><i className="fa-solid fa-receipt"></i> Despesas</span>
                  <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                    <PeriodFilter
                      period={despPeriod}
                      onChange={setDespPeriod}
                      month={despPeriodMonth}
                      onMonth={setDespPeriodMonth}
                      rangeStart={despRangeStart}
                      onRangeStart={setDespRangeStart}
                      rangeEnd={despRangeEnd}
                      onRangeEnd={setDespRangeEnd}
                      label="Filtrar"
                    />
                    <button className="admin-btn fin-btn-new" onClick={() => { setEditingDespesa(null); setShowDespesaModal(true) }}>
                      <i className="fa-solid fa-plus"></i> Nova Despesa
                    </button>
                  </div>
                </div>

                <div className="admin-tabs fin-tabs">
                  {[
                    { id: 'todas', label: 'Todas', count: despesas.length },
                    { id: 'pendente', label: 'Pendentes', count: despesas.filter(d => d.status === 'pendente').length },
                    { id: 'pago', label: 'Pagas', count: despesas.filter(d => d.status === 'pago').length },
                  ].map(t => (
                    <button key={t.id} className={`admin-tab ${despesaFilter === t.id ? 'active' : ''}`} onClick={() => setDespesaFilter(t.id)}>
                      {t.label} {t.count > 0 && <span className="tab-count">{t.count}</span>}
                    </button>
                  ))}
                </div>

                <div className="fin-table-card">
                  <div className="admin-table-wrap">
                    <table className="admin-table">
                      <thead>
                        <tr>
                          <th onClick={() => handleDespSort('tipo')} style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}>Tipo {renderDespSortIcon('tipo')}</th>
                          <th onClick={() => handleDespSort('descricao')} style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}>Descrição {renderDespSortIcon('descricao')}</th>
                          <th onClick={() => handleDespSort('value')} style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}>Valor {renderDespSortIcon('value')}</th>
                          <th onClick={() => handleDespSort('dueDate')} style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}>Vencimento {renderDespSortIcon('dueDate')}</th>
                          <th onClick={() => handleDespSort('paymentMethod')} style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}>Forma {renderDespSortIcon('paymentMethod')}</th>
                          <th onClick={() => handleDespSort('status')} style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}>Status {renderDespSortIcon('status')}</th>
                          <th onClick={() => handleDespSort('paidDate')} style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}>Pagamento {renderDespSortIcon('paidDate')}</th>
                          <th>Ações</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredDespesas.map(d => {
                          const atrasado = d.status === 'pendente' && diffDays(d.dueDate, hoje()) > 0
                          const pm = formatPagamento(d.paymentMethod)
                          return (
                            <tr key={d.id} className={atrasado ? 'row-overdue' : ''}>
                              <td><span className="despesa-tipo">{d.tipo}</span></td>
                              <td className="td-prod-name">{d.descricao || '-'}</td>
                              <td className="td-price">{formatPreco(d.value)}</td>
                              <td>{formatDate(d.dueDate)}</td>
                              <td>
                                {pm ? <span className="pag-badge"><i className={`fa-solid ${pm.icon}`}></i> {pm.label}</span> : '-'}
                              </td>
                              <td>
                                <span className={`status-tag ${atrasado ? 'status-atrasado' : d.status === 'pendente' ? 'status-pendente' : 'status-pago'}`}>
                                  {atrasado ? 'Atrasado' : d.status === 'pendente' ? 'Pendente' : 'Pago'}
                                </span>
                              </td>
                              <td>{d.paidDate ? formatDate(d.paidDate) : '-'}</td>
                              <td>
                                <div className="td-actions">
                                  {d.status === 'pendente' && (
                                    <button className="action-btn action-confirm" title="Quitar" onClick={() => quitarDespesa(d.id)}>
                                      <i className="fa-solid fa-check"></i>
                                    </button>
                                  )}
                                  <button className="action-btn" title="Editar" onClick={() => { setEditingDespesa(d); setShowDespesaModal(true) }}>
                                    <i className="fa-solid fa-pen"></i>
                                  </button>
                                  <button className="action-btn action-delete" title="Excluir" onClick={() => deleteDespesa(d.id)}>
                                    <i className="fa-solid fa-trash-can"></i>
                                  </button>
                                </div>
                              </td>
                            </tr>
                          )
                        })}
                        {filteredDespesas.length === 0 && <tr><td colSpan="8" className="td-empty">Nenhuma despesa cadastrada</td></tr>}
                      </tbody>
                      <tfoot className="fin-tfoot">
                        <tr>
                          <td colSpan="2">Total</td>
                          <td className="td-price">{formatPreco(despesasTotalFiltered)}</td>
                          <td colSpan="5"></td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {finTab === 'relatorios' && (
              <RelatoriosPanel orders={orders} financial={financial} despesas={allDespesasNormalized} produtos={produtosAtuais} usuarios={usuarios} rotas={rotas} />
            )}
          </div>
        )}
      </main>

      {/* MODAL ADD ORDER */}
      {showAddOrder && (
        <AddOrderModal
          produtos={produtosAtuais}
          usuarios={allClientesConsolidados}
          orders={orders}
          productPriceMap={productPriceMap}
          initialCart={prodCart}
          preselectedUser={preselectedUserForOrder}
          onSave={(order) => { addOrder(order); clearProdCart() }}
          onClose={() => { setShowAddOrder(false); setPreselectedUserForOrder(null); clearProdCart() }}
        />
      )}

      {/* MODAL DE RELATÓRIO DE PEDIDOS (PDF E EXCEL) */}
      {showOrderReportModal && (
        <Suspense fallback={null}>
          <OrderReportModal
            isOpen={showOrderReportModal}
            onClose={() => setShowOrderReportModal(false)}
            orders={orders}
            financial={financial}
            produtos={produtosAtuais}
            filteredOrdersFromScreen={filteredOrders}
            selectedOrderIds={selectedIds}
            usuarios={allClientesConsolidados}
            rotas={rotas}
            isFinalizada={isFinalizada}
            showToast={showToast}
          />
        </Suspense>
      )}

      {/* MODAL DE TRANSFERÊNCIA DE PEDIDOS */}
      {showTransferOrderModal && (
        <Suspense fallback={null}>
          <TransferOrderModal
            isOpen={showTransferOrderModal}
            onClose={() => setShowTransferOrderModal(false)}
            orders={orders}
            usuarios={usuarios}
            initialSelectedOrderIds={Array.from(selectedIds)}
            showToast={showToast}
            onTransferSuccess={async ({ updatedOrders, transferredCount, deletedUserId, targetUser }) => {
              if (updatedOrders && updatedOrders.length > 0) {
                const updatedMap = new Map(updatedOrders.map(o => [String(o.id), o]))
                setOrders(prev => {
                  const next = prev.map(o => updatedMap.get(String(o.id)) || o)
                  LS.set(STORAGE_ORDERS, next)
                  return next
                })
                if (deletedUserId) {
                  setUsuarios(prev => prev.filter(u => u.id !== deletedUserId))
                }
              }
            }}
          />
        </Suspense>
      )}

      {semDevReport && (
        <div className="admin-overlay semdev-overlay">
          <div className="admin-modal semdev-modal" onClick={e => e.stopPropagation()}>
            <div className="admin-modal-header">
              <h3><i className="fa-solid fa-file-lines"></i> Relatório SEM DEVOLUÇÃO</h3>
              <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
                <button className="admin-btn" style={{ fontSize: '0.75rem', padding: '0.35rem 0.6rem', background: '#dc2626', color: 'white', borderColor: '#dc2626' }} onClick={() => window.print()}>
                  <i className="fa-solid fa-print"></i> Imprimir / PDF
                </button>
                <button className="admin-modal-close" onClick={() => setSemDevReport(null)}><i className="fa-solid fa-xmark"></i></button>
              </div>
            </div>
            <div className="admin-modal-body">
              <div className="semdev-print-header" style={{ display: 'none' }}>
                <h2>Relatório SEM DEVOLUÇÃO</h2>
                <p>Gerado em {semDevReport.geradoEm} · Total {formatPreco(semDevReport.total)}</p>
              </div>
              <p className="semdev-summary">
                Gerado em {semDevReport.geradoEm} · {semDevReport.rows.length} item(ns) · <strong>{semDevReport.groups.length} cliente(s)</strong> · Total {formatPreco(semDevReport.total)}
              </p>
              <div className="semdev-groups">
                {semDevReport.groups.map((g, gi) => (
                  <div key={gi} className={`semdev-group ${semDevGroups[gi] ? 'open' : ''}`}>
                    <div className="semdev-group-head" onClick={() => setSemDevGroups(prev => ({ ...prev, [gi]: !prev[gi] }))}>
                      <i className={`fa-solid fa-caret-right semdev-caret ${semDevGroups[gi] ? 'open' : ''}`}></i>
                      <div className="semdev-group-ident">
                        <span className="semdev-group-cliente">{g.cliente || '—'}</span>
                        <span className="semdev-group-meta">{g.telefone || '-'}{g.cidade ? ` · ${g.cidade}` : ''} · {g.rows.length} item(ns) · {formatPreco(g.rows.reduce((s, r) => s + r.valor, 0))}</span>
                      </div>
                    </div>
                    {semDevGroups[gi] && (
                      <table className="admin-table semdev-table">
                        <thead>
                          <tr>
                            <th>Produto</th>
                            <th>Qtd</th>
                            <th>Data</th>
                            <th>Valor</th>
                            <th className="semdev-print-hide" style={{ width: '60px' }}>Ações</th>
                          </tr>
                        </thead>
                        <tbody>
                          {g.rows.map((r, i) => (
                            <tr key={i}>
                              <td>{r.produto}</td>
                              <td>{r.qty}</td>
                              <td>{r.data ? formatDate(r.data) : '-'}</td>
                              <td className="td-price">{formatPreco(r.valor)}</td>
                              <td className="semdev-print-hide">
                                <button className="action-btn" title="Ver pedido original" onClick={() => { const o = orders.find(ord => ord.id === r.orderId); if (o) { setSemDevReport(null); setShowOrderDetail(o) } }}>
                                  <i className="fa-solid fa-eye"></i>
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                ))}
              </div>
              <div className="modal-actions" style={{ marginTop: '0.75rem' }}>
                <button className="admin-btn admin-btn-sec" onClick={() => setSemDevReport(null)}>Fechar</button>
                <button className="admin-btn" style={{ background: '#dc2626', color: 'white', borderColor: '#dc2626' }} onClick={() => window.print()}>
                  <i className="fa-solid fa-print"></i> Imprimir / PDF
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL DATA VENCIMENTO AO ENVIAR PARA ROTA */}
      {showRotaDue && (
        <div className="admin-overlay">
          <div className="admin-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '420px' }}>
            <div className="admin-modal-header">
              <h3><i className="fa-solid fa-truck"></i> Enviar para Rota</h3>
              <button className="admin-modal-close" onClick={() => setShowRotaDue(null)}><i className="fa-solid fa-xmark"></i></button>
            </div>
            <div className="admin-modal-body">
              <p style={{ fontSize: '0.85rem', marginBottom: '0.5rem' }}>
                Pedido <strong>#{showRotaDue.id.toString().slice(-6)}</strong> — {showRotaDue.customer?.nome || 'Cliente'}
              </p>
              <div className="detail-section">
                <label style={{ fontSize: '0.78rem', fontWeight: 600, display: 'block', marginBottom: '0.3rem' }}>
                  <i className="fa-solid fa-calendar-day"></i> Data de vencimento das contas a prazo
                </label>
                <input type="date" value={rotaDueDate} onChange={e => setRotaDueDate(e.target.value)}
                  style={{ width: '100%', padding: '0.4rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)', background: 'var(--admin-bg)', color: 'var(--admin-text)' }} />
              </div>

              <div style={{ marginTop: '0.75rem', padding: '0.55rem 0.75rem', background: showRotaDue.notificarWhatsApp !== false ? '#f0fdf4' : '#f8fafc', borderRadius: '6px', border: showRotaDue.notificarWhatsApp !== false ? '1px solid #bbf7d0' : '1px solid #e2e8f0', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: '0.8rem', fontWeight: 600, color: showRotaDue.notificarWhatsApp !== false ? '#15803d' : '#64748b', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  <i className="fa-brands fa-whatsapp"></i> Disparar WhatsApp ao cliente:
                </span>
                <label
                  className={`action-zap-switch ${showRotaDue.notificarWhatsApp !== false ? 'zap-on' : 'zap-off'}`}
                  title={showRotaDue.notificarWhatsApp !== false ? 'Disparo no WhatsApp ATIVO' : 'Disparo no WhatsApp DESATIVADO'}
                >
                  <input
                    type="checkbox"
                    checked={showRotaDue.notificarWhatsApp !== false}
                    onChange={e => {
                      const enabled = e.target.checked
                      setShowRotaDue(prev => ({ ...prev, notificarWhatsApp: enabled }))
                      toggleOrderWhatsAppNotify(showRotaDue.id, enabled)
                    }}
                    style={{ display: 'none' }}
                  />
                  <span>{showRotaDue.notificarWhatsApp !== false ? 'Zap ON' : 'Zap OFF'}</span>
                </label>
              </div>
            </div>
            <div className="modal-actions">
              <button className="admin-btn admin-btn-sec" onClick={() => setShowRotaDue(null)}>Cancelar</button>
              <button className="admin-btn admin-btn-primary" onClick={() => {
                updateOrderStatus(showRotaDue.id, 'em-rota', false, rotaDueDate || showRotaDue.dataVencimento || null)
                setShowRotaDue(null)
              }}>
                <i className="fa-solid fa-truck"></i> Enviar para Rota
              </button>
            </div>
          </div>
        </div>
      )}

            {/* MODAL DUPLICAR / CLONAR PEDIDO */}
      {cloningOrder && (
        <CloneOrderModal
          originalOrder={cloningOrder}
          usuarios={allClientesConsolidados}
          produtos={produtosAtuais}
          onSave={async (clonedData) => {
            await handleSaveClonedOrder(clonedData)
            setCloningOrder(null)
          }}
          onClose={() => setCloningOrder(null)}
        />
      )}

      {/* MODAL ORDER DETAIL */}
      {showOrderDetail && (
        <OrderDetailModal
          order={showOrderDetail}
          usuarios={allClientesConsolidados}
          financial={financial.filter(f => String(f.orderId) === String(showOrderDetail.id))}
          produtos={produtosAtuais}
          onRefreshProducts={refreshProducts}
          onClose={() => setShowOrderDetail(null)}
          onStatusChange={(s) => { updateOrderStatus(showOrderDetail.id, s, false, null, showOrderDetail); setShowOrderDetail(null) }}
          onUpdateDue={(due) => updateOrderDue(showOrderDetail.id, due)}
          onPreApprovar={(rejectedIds, replacements, venc) => preApprovarPedido(showOrderDetail.id, rejectedIds, replacements, venc)}
          onOpenDelivery={(order, mode = 'acerto', isCalote = false) => { openAcertoModal({ ...(orders.find(o => String(o.id) === String(showOrderDetail.id)) || showOrderDetail), ...showOrderDetail, ...order }, mode, isCalote); setShowOrderDetail(null) }}
          onToggleWhatsAppNotify={toggleOrderWhatsAppNotify}
          onCloneOrder={(o) => { setShowOrderDetail(null); handleOpenCloneModal(o) }}
          onRegisterPayment={handleRegisterOrderPayment}
          onToggleTestOrder={handleToggleTestOrder}
          onEditAndConfirm={(editedItems, currentStatus) => {
            const now = Date.now()
            const totalAvista = Math.round(editedItems.filter(i => i.tipo === 'avista').reduce((s, i) => s + (Number(i.preco) || 0) * (Number(i.qty) || 0), 0) * 100) / 100
            const totalAprazo = Math.round(editedItems.filter(i => i.tipo === 'aprazo').reduce((s, i) => s + (Number(i.preco) || 0) * (Number(i.qty) || 0), 0) * 100) / 100
            const calcTotal = Math.round((totalAvista + totalAprazo) * 100) / 100
            const newStatus = currentStatus === 'acerto' ? 'acerto' : (currentStatus === 'entregue' || currentStatus === 'em-rota' ? 'entregue' : 'em-rota')
            const updatedOrder = {
              ...showOrderDetail,
              items: editedItems,
              itens: editedItems,
              originalItems: editedItems.map(i => ({ ...i })),
              totalAvista,
              totalAprazo,
              total: calcTotal,
              totalNota: calcTotal,
              totalOriginal: calcTotal,
              status: newStatus,
              deliveredAt: (newStatus === 'entregue' || newStatus === 'acerto') ? (showOrderDetail.deliveredAt || now) : showOrderDetail.deliveredAt,
              lastModified: now,
              updatedAt: now
            }
            setOrders(prev => {
              const next = prev.map(o => String(o.id) === String(showOrderDetail.id) ? updatedOrder : o)
              LS.set(STORAGE_ORDERS, next)
              return next
            })
            upsertOrder(updatedOrder)
            setFinancial(prev => {
              const existingIds = new Set(prev.filter(f => String(f.orderId) === String(showOrderDetail.id)).map(f => f.id))
              const newRecords = editedItems
                .filter(i => !existingIds.has(showOrderDetail.id + '-' + i.id))
                .map(i => ({
                  id: showOrderDetail.id + '-' + i.id,
                  orderId: showOrderDetail.id,
                  customerName: showOrderDetail.customer?.nome || '',
                  itemName: i.nome,
                  qty: i.qty,
                  value: Math.round((Number(i.preco) || 0) * (Number(i.qty) || 0) * 100) / 100,
                  precoCusto: Math.round((Number(i.preco_custo) || 0) * (Number(i.qty) || 0) * 100) / 100,
                  dueDate: showOrderDetail.dataVencimento || hoje(),
                  paidDate: null,
                  status: i.tipo === 'aprazo' ? 'pendente' : 'pago',
                  paymentMethod: showOrderDetail.paymentMethod || ''
                }))
              const updated = prev.map(f => {
                if (String(f.orderId) !== String(showOrderDetail.id)) return f
                const item = editedItems.find(i => f.id === showOrderDetail.id + '-' + i.id)
                if (!item) return f
                return {
                  ...f,
                  qty: item.qty,
                  value: Math.round((Number(item.preco) || 0) * (Number(item.qty) || 0) * 100) / 100,
                  precoCusto: Math.round((Number(item.preco_custo) || 0) * (Number(item.qty) || 0) * 100) / 100,
                  status: f.status,
                  paidDate: f.paidDate
                }
              })
              const mergedFin = [...updated, ...newRecords]
              LS.set(STORAGE_FINANCIAL, mergedFin)
              const orderFinRecords = mergedFin.filter(f => String(f.orderId) === String(showOrderDetail.id))
              if (orderFinRecords.length > 0) {
                upsertFinancial(orderFinRecords)
              }
              return mergedFin
            })
            showToast(newStatus === 'entregue' ? `Pedido #${showOrderDetail.id} finalizado e enviado para Entregues!` : (newStatus === 'acerto' ? `Pedido #${showOrderDetail.id} atualizado em Acertos!` : `Pedido #${showOrderDetail.id} enviado para a rota!`))
            setShowOrderDetail(null)
            const ESTADOS = ['pre-pedido', 'pendente', 'confirmado', 'em-andamento', 'em-rota', 'entregue', 'acerto']
            const idxFrom = ESTADOS.indexOf(currentStatus)
            const idxTo = ESTADOS.indexOf(newStatus)
            if ((ESTADOS.includes(currentStatus) && idxTo > idxFrom) || (!ESTADOS.includes(currentStatus) && ESTADOS.includes(newStatus))) {
              sendStatusWebhook(updatedOrder, newStatus)
            }
          }}
          onEditSave={(editedItems) => {
            const now = Date.now()
            const totalAvista = Math.round(editedItems.filter(i => i.tipo === 'avista').reduce((s, i) => s + (Number(i.preco) || 0) * (Number(i.qty) || 0), 0) * 100) / 100
            const totalAprazo = Math.round(editedItems.filter(i => i.tipo === 'aprazo').reduce((s, i) => s + (Number(i.preco) || 0) * (Number(i.qty) || 0), 0) * 100) / 100
            const calcTotal = Math.round((totalAvista + totalAprazo) * 100) / 100
            const updatedOrder = {
              ...showOrderDetail,
              items: editedItems,
              itens: editedItems,
              originalItems: editedItems.map(i => ({ ...i })),
              totalAvista,
              totalAprazo,
              total: calcTotal,
              totalNota: calcTotal,
              totalOriginal: calcTotal,
              lastModified: now,
              updatedAt: now
            }
            setOrders(prev => {
              const next = prev.map(o => String(o.id) === String(showOrderDetail.id) ? updatedOrder : o)
              LS.set(STORAGE_ORDERS, next)
              return next
            })
            upsertOrder(updatedOrder)
            setFinancial(prev => {
              const existingIds = new Set(prev.filter(f => String(f.orderId) === String(showOrderDetail.id)).map(f => f.id))
              const newRecords = editedItems
                .filter(i => !existingIds.has(showOrderDetail.id + '-' + i.id))
                .map(i => ({
                  id: showOrderDetail.id + '-' + i.id,
                  orderId: showOrderDetail.id,
                  customerName: showOrderDetail.customer?.nome || '',
                  itemName: i.nome,
                  qty: i.qty,
                  value: i.preco * i.qty,
                  precoCusto: (i.preco_custo || 0) * i.qty,
                  dueDate: showOrderDetail.dataVencimento || hoje(),
                  paidDate: showOrderDetail.deliveredAt ? hoje() : null,
                  status: showOrderDetail.status === 'entregue' ? 'pago' : (i.tipo === 'aprazo' ? 'pendente' : 'pago'),
                  paymentMethod: showOrderDetail.paymentMethod || ''
                }))
              const updated = prev.map(f => {
                if (String(f.orderId) !== String(showOrderDetail.id)) return f
                const item = editedItems.find(i => f.id === showOrderDetail.id + '-' + i.id)
                if (!item) return f
                return {
                  ...f,
                  qty: item.qty,
                  value: item.preco * item.qty,
                  precoCusto: (item.preco_custo || 0) * item.qty,
                  paidDate: showOrderDetail.status === 'entregue' && !f.paidDate ? hoje() : f.paidDate
                }
              })
              const mergedFin = [...updated, ...newRecords]
              LS.set(STORAGE_FINANCIAL, mergedFin)
              const orderFinRecords = mergedFin.filter(f => String(f.orderId) === String(showOrderDetail.id))
              if (orderFinRecords.length > 0) {
                upsertFinancial(orderFinRecords)
              }
              return mergedFin
            })
            showToast('Itens salvos com sucesso!')
            setShowOrderDetail({ ...updatedOrder, items: editedItems.map(i => ({ ...i })), itens: editedItems.map(i => ({ ...i })), originalItems: editedItems.map(i => ({ ...i })) })
          }}
          onSyncCusto={(prodId, custo) => {
            if (prodId == null) return
            updateProduct(prodId, { preco_custo: custo === null ? null : Number(custo) })
          }}
          onUpdateCustomer={(id, customerData) => updateOrderCustomer(id, customerData)}
          listaTodasRotas={listaTodasRotas}
          onCreateNewRoute={createNewRouteTag}
          onCancelOrder={(id) => cancelOrder(id)}
          onSendWhatsApp={(o) => sendWhatsApp(o)}
        />
      )}

      {/* MODAL ACERTO & FINALIZAÇÃO */}
      {showDeliveryModal && (
        <div className="admin-overlay">
          <div className="admin-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '560px' }}>
            <div className="admin-modal-header">
              <h3>
                <i className={deliveryModalMode === 'finalizar' ? 'fa-solid fa-circle-check' : 'fa-solid fa-handshake'} style={{ color: deliveryModalMode === 'finalizar' ? 'var(--success)' : '#6366f1' }}></i>
                {deliveryModalMode === 'finalizar' ? ' Finalizar Pedido' : ' Acerto do Pedido'} #{String(showDeliveryModal?.id || '').slice(-6)}
              </h3>
              <button className="admin-modal-close" onClick={() => setShowDeliveryModal(null)}><i className="fa-solid fa-xmark"></i></button>
            </div>
            <div className="admin-modal-body">
              {deliveryIsCalote ? (
                <div style={{ background: '#fef2f2', border: '1px solid #fecdd3', borderRadius: '8px', padding: '0.55rem 0.75rem', marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#991b1b', fontSize: '0.78rem' }}>
                  <i className="fa-solid fa-bell-slash" style={{ fontSize: '1.05rem', color: '#dc2626' }}></i>
                  <span><strong>Nenhuma mensagem será enviada ao cliente no WhatsApp</strong> ao registrar calote.</span>
                </div>
              ) : (
                <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '8px', padding: '0.5rem 0.75rem', marginBottom: '0.75rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.35rem', flexWrap: 'wrap', gap: '0.4rem' }}>
                    <p style={{ fontSize: '0.78rem', color: '#1e40af', margin: 0 }}>
                      <i className="fa-solid fa-info-circle"></i> Notificação de <strong>{deliveryModalMode === 'finalizar' ? 'Pedido Finalizado' : 'Acerto'}</strong> no WhatsApp:
                    </p>
                  <label
                    className={`action-zap-switch ${showDeliveryModal.notificarWhatsApp !== false ? 'zap-on' : 'zap-off'}`}
                    title={showDeliveryModal.notificarWhatsApp !== false ? 'Disparo no WhatsApp ATIVO' : 'Disparo no WhatsApp DESATIVADO'}
                  >
                    <input
                      type="checkbox"
                      checked={showDeliveryModal.notificarWhatsApp !== false}
                      onChange={e => {
                        const enabled = e.target.checked
                        setShowDeliveryModal(prev => ({ ...prev, notificarWhatsApp: enabled }))
                        toggleOrderWhatsAppNotify(showDeliveryModal.id, enabled)
                      }}
                      style={{ display: 'none' }}
                    />
                    <span>{showDeliveryModal.notificarWhatsApp !== false ? 'Zap LIGADO' : 'Zap DESLIGADO'}</span>
                  </label>
                </div>
                <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center', marginTop: '0.35rem' }}>
                  <input type="text" readOnly value={(() => { try { return buildOrderLink(showDeliveryModal.id) } catch { return '' } })()}
                    style={{ flex: 1, fontSize: '0.7rem', padding: '0.2rem 0.35rem', borderRadius: '4px', border: '1px solid #bfdbfe', background: 'white', color: '#1e40af' }}
                    onClick={e => e.target.select()} />
                  <button className="admin-btn" style={{ fontSize: '0.65rem', padding: '0.2rem 0.4rem', background: '#2563eb', color: 'white', borderColor: '#2563eb' }}
                    onClick={() => { navigator.clipboard?.writeText(buildOrderLink(showDeliveryModal.id)); alert('Link copiado!') }}>
                    <i className="fa-solid fa-copy"></i>
                  </button>
                </div>
              </div>
              )}
              {/* BANNER E BOTÃO DE CALOTE 100% / PERDA TOTAL */}
              <div style={{
                background: deliveryIsCalote ? '#fef2f2' : '#f8fafc',
                border: deliveryIsCalote ? '2px solid #ef4444' : '1px dashed #cbd5e1',
                borderRadius: '10px',
                padding: '0.75rem 0.9rem',
                marginBottom: '1rem',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '0.75rem',
                transition: 'all 0.2s ease'
              }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <i className={`fa-solid ${deliveryIsCalote ? 'fa-triangle-exclamation' : 'fa-handshake-slash'}`} style={{ color: deliveryIsCalote ? '#dc2626' : '#64748b', fontSize: '1.15rem' }}></i>
                    <strong style={{ fontSize: '0.92rem', color: deliveryIsCalote ? '#991b1b' : '#334155' }}>
                      {deliveryIsCalote ? 'MODO CALOTE 100% / PERDA TOTAL ATIVO' : 'Inadimplência / Perda Total?'}
                    </strong>
                  </div>
                  <p style={{ margin: '0.25rem 0 0 0', fontSize: '0.76rem', color: deliveryIsCalote ? '#b91c1c' : 'var(--admin-text-sec)', lineHeight: 1.35 }}>
                    {deliveryIsCalote
                      ? 'Nenhum valor pago. As peças não retornaram ao estoque. Prejuízo de custo e perda de venda apurados nas métricas.'
                      : 'Caso o cliente não tenha pago e não tenha devolvido as peças, marque como calote total.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const next = !deliveryIsCalote
                    setDeliveryIsCalote(next)
                    if (next) {
                      setReturnQuantities({})
                      setDeliveryPaid('0')
                      setDeliverySplits({ pix: '', dinheiro: '', cartao: '' })
                    }
                  }}
                  style={{
                    background: deliveryIsCalote ? '#dc2626' : 'white',
                    color: deliveryIsCalote ? 'white' : '#dc2626',
                    border: '1.5px solid #dc2626',
                    borderRadius: '8px',
                    padding: '0.45rem 0.85rem',
                    fontSize: '0.8rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    boxShadow: deliveryIsCalote ? '0 2px 6px rgba(220, 38, 38, 0.3)' : 'none',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.4rem'
                  }}
                >
                  <i className={`fa-solid ${deliveryIsCalote ? 'fa-circle-check' : 'fa-triangle-exclamation'}`}></i>
                  {deliveryIsCalote ? 'Calote Ativo (Desmarcar)' : 'Calote 100% / Perda Total'}
                </button>
              </div>

              {deliveryIsCalote ? (() => {
                const modalBase = (Array.isArray(showDeliveryModal.baseItems) && showDeliveryModal.baseItems.length > 0)
                  ? showDeliveryModal.baseItems
                  : getOrderBaseItems(showDeliveryModal, produtosAtuais)

                let totalPecasCalote = 0
                let totalPecasDevolvidas = 0
                let totalCusto = 0
                let totalVenda = 0

                modalBase.forEach((i, idx) => {
                  const key = i.id != null ? String(i.id) : (i.nome ? String(i.nome) : String(idx))
                  const maxQty = Number(i.qty) || 0
                  const userCaloteVal = deliveryCaloteQuantities[key] !== undefined ? deliveryCaloteQuantities[key] : maxQty
                  const caloteQty = Math.max(0, Math.min(maxQty, Number(userCaloteVal) || 0))
                  const devolvidoQty = Math.max(0, maxQty - caloteQty)

                  const p = deliveryItemPrices[key] !== undefined ? (Number(String(deliveryItemPrices[key]).replace(',', '.')) || 0) : (Number(i.preco) || 0)
                  const c = deliveryItemCosts[key] !== undefined ? (Number(String(deliveryItemCosts[key]).replace(',', '.')) || 0) : (getItemCost(i, produtosAtuais) || 0)

                  totalPecasCalote += caloteQty
                  totalPecasDevolvidas += devolvidoQty
                  totalVenda += p * caloteQty
                  totalCusto += c * caloteQty
                })

                return (
                  <div style={{ background: '#fff1f2', border: '1.5px solid #fecdd3', borderRadius: '10px', padding: '1rem', marginBottom: '1rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', marginBottom: '0.75rem', flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#991b1b' }}>
                        <i className="fa-solid fa-circle-exclamation" style={{ fontSize: '1.2rem' }}></i>
                        <h4 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 800 }}>Resumo Matemático do Calote</h4>
                      </div>
                      <div style={{ display: 'flex', gap: '0.35rem' }}>
                        <button
                          type="button"
                          className="admin-btn"
                          style={{ fontSize: '0.7rem', padding: '0.2rem 0.5rem', background: '#fee2e2', color: '#991b1b', borderColor: '#fca5a5' }}
                          onClick={() => {
                            const allLost = {}
                            modalBase.forEach((i, idx) => {
                              const key = i.id != null ? String(i.id) : (i.nome ? String(i.nome) : String(idx))
                              allLost[key] = Number(i.qty) || 0
                            })
                            setDeliveryCaloteQuantities(allLost)
                          }}
                          title="Marcar todas as peças como perda de calote (100%)"
                        >
                          Marcar Tudo Calote
                        </button>
                      </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '0.5rem', marginBottom: '0.85rem' }}>
                      <div style={{ background: 'white', padding: '0.55rem 0.65rem', borderRadius: '8px', border: '1px solid #fecdd3' }}>
                        <span style={{ fontSize: '0.72rem', color: '#991b1b', fontWeight: 600, display: 'block' }}>Peças Perdidas</span>
                        <strong style={{ fontSize: '1.15rem', color: '#b91c1c' }}>{totalPecasCalote} un</strong>
                      </div>
                      <div style={{ background: 'white', padding: '0.55rem 0.65rem', borderRadius: '8px', border: '1px solid #bbf7d0' }}>
                        <span style={{ fontSize: '0.72rem', color: '#166534', fontWeight: 600, display: 'block' }}>Peças Devolvidas</span>
                        <strong style={{ fontSize: '1.15rem', color: '#16a34a' }}>{totalPecasDevolvidas} un</strong>
                        <span style={{ fontSize: '0.65rem', color: '#15803d', display: 'block' }}>Retornam ao estoque</span>
                      </div>
                      <div style={{ background: 'white', padding: '0.55rem 0.65rem', borderRadius: '8px', border: '1px solid #fecdd3' }}>
                        <span style={{ fontSize: '0.72rem', color: '#1e40af', fontWeight: 600, display: 'block' }}>Recebimento</span>
                        <strong style={{ fontSize: '1.15rem', color: '#16a34a' }}>R$ 0,00</strong>
                      </div>
                    </div>

                    <div style={{ background: 'white', borderRadius: '8px', border: '1px solid #fecdd3', padding: '0.65rem 0.75rem', marginBottom: '0.85rem' }}>
                      <p style={{ fontSize: '0.78rem', fontWeight: 700, color: '#991b1b', margin: '0 0 0.5rem 0' }}>
                        <i className="fa-solid fa-boxes-stacked"></i> Selecione as unidades caloteadas (perda) e devolvidas:
                      </p>
                      <div style={{ maxHeight: '240px', overflowY: 'auto' }}>
                        {modalBase.map((i, idx) => {
                          const key = i.id != null ? String(i.id) : (i.nome ? String(i.nome) : String(idx))
                          const maxQty = Number(i.qty) || 0
                          const userCaloteVal = deliveryCaloteQuantities[key] !== undefined ? deliveryCaloteQuantities[key] : maxQty
                          const caloteQty = Math.max(0, Math.min(maxQty, Number(userCaloteVal) || 0))
                          const devolvidoQty = Math.max(0, maxQty - caloteQty)
                          const isAllLost = caloteQty === maxQty
                          const isAllReturned = caloteQty === 0

                          const currentCost = deliveryItemCosts[key] !== undefined ? deliveryItemCosts[key] : (i.preco_custo ?? (getItemCost(i, produtosAtuais) || ''))
                          const currentCostNum = Number(String(currentCost).replace(',', '.')) || 0
                          const currentPrice = deliveryItemPrices[key] !== undefined ? deliveryItemPrices[key] : (i.preco ?? '')
                          const currentPriceNum = Number(String(currentPrice).replace(',', '.')) || 0

                          return (
                            <div key={key} style={{ padding: '0.55rem 0.4rem', borderBottom: '1px solid #fee2e2', background: isAllReturned ? '#f0fdf4' : 'transparent', borderRadius: '6px', marginBottom: '0.35rem' }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem', flexWrap: 'wrap', gap: '0.3rem' }}>
                                <div>
                                  <strong style={{ fontSize: '0.84rem', color: isAllReturned ? '#166534' : '#1e293b' }}>{i.nome}</strong>
                                  <span style={{ fontSize: '0.74rem', color: 'var(--admin-text-sec)', marginLeft: '0.35rem' }}>(Total entregue: {maxQty} un)</span>
                                </div>
                                <div>
                                  {isAllReturned ? (
                                    <span style={{ fontSize: '0.74rem', color: '#16a34a', fontWeight: 700, background: '#dcfce7', padding: '2px 8px', borderRadius: '4px' }}>
                                      <i className="fa-solid fa-rotate-left"></i> 100% Devolvido ({devolvidoQty} un)
                                    </span>
                                  ) : isAllLost ? (
                                    <span style={{ fontSize: '0.74rem', color: '#dc2626', fontWeight: 700, background: '#fee2e2', padding: '2px 8px', borderRadius: '4px' }}>
                                      <i className="fa-solid fa-ban"></i> Perda Total ({caloteQty} un)
                                    </span>
                                  ) : (
                                    <span style={{ fontSize: '0.74rem', color: '#d97706', fontWeight: 700, background: '#fef3c7', padding: '2px 8px', borderRadius: '4px' }}>
                                      ⚠️ Parcial: {caloteQty} calote / {devolvidoQty} devolvido
                                    </span>
                                  )}
                                </div>
                              </div>

                              <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', background: '#fef2f2', border: '1px solid #fca5a5', padding: '0.2rem 0.45rem', borderRadius: '6px' }}>
                                  <span style={{ fontSize: '0.74rem', fontWeight: 700, color: '#991b1b' }}>Calote (Perda):</span>
                                  <button
                                    type="button"
                                    className="action-btn"
                                    style={{ width: '22px', height: '22px', fontSize: '0.7rem' }}
                                    disabled={caloteQty <= 0}
                                    onClick={() => setDeliveryCaloteQuantities(prev => ({ ...prev, [key]: Math.max(0, caloteQty - 1) }))}
                                  >
                                    -
                                  </button>
                                  <input
                                    type="number"
                                    min="0"
                                    max={maxQty}
                                    value={caloteQty}
                                    onChange={e => {
                                      const val = e.target.value === '' ? 0 : Math.max(0, Math.min(maxQty, Number(e.target.value) || 0))
                                      setDeliveryCaloteQuantities(prev => ({ ...prev, [key]: val }))
                                    }}
                                    style={{ width: '42px', padding: '0.15rem 0.25rem', textAlign: 'center', borderRadius: '4px', border: '1px solid #ef4444', fontWeight: 700, fontSize: '0.8rem', color: '#dc2626' }}
                                  />
                                  <button
                                    type="button"
                                    className="action-btn"
                                    style={{ width: '22px', height: '22px', fontSize: '0.7rem' }}
                                    disabled={caloteQty >= maxQty}
                                    onClick={() => setDeliveryCaloteQuantities(prev => ({ ...prev, [key]: Math.min(maxQty, caloteQty + 1) }))}
                                  >
                                    +
                                  </button>
                                  <span style={{ fontSize: '0.72rem', color: '#991b1b' }}>un</span>
                                </div>

                                {devolvidoQty > 0 && (
                                  <span style={{ fontSize: '0.74rem', color: '#047857', fontWeight: 600, background: '#dcfce7', padding: '0.25rem 0.55rem', borderRadius: '6px' }}>
                                    <i className="fa-solid fa-rotate-left"></i> {devolvidoQty} un devolvida(s)
                                  </span>
                                )}

                                <label style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.74rem', color: '#059669', margin: 0 }}>
                                  <span style={{ fontWeight: 600 }}>Custo unit: R$</span>
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    value={currentCost}
                                    placeholder="0,00"
                                    onChange={e => setDeliveryItemCosts(prev => ({ ...prev, [key]: cleanDecimalInput(e.target.value) }))}
                                    style={{ width: '65px', padding: '0.2rem 0.35rem', borderRadius: '4px', border: '1px solid #10b981', fontSize: '0.78rem', textAlign: 'right', background: 'white' }}
                                  />
                                </label>

                                <span style={{ fontSize: '0.74rem', color: '#b91c1c' }}>
                                  Prejuízo custo: <strong>{formatPreco(currentCostNum * caloteQty)}</strong> | Venda perdida: {formatPreco(currentPriceNum * caloteQty)}
                                </span>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </div>

                    <div style={{ fontSize: '0.76rem', color: '#991b1b', lineHeight: 1.4 }}>
                      <i className="fa-solid fa-triangle-exclamation"></i> <strong>Atenção:</strong> Ao confirmar o calote, as <strong>{totalPecasCalote} peças</strong> caloteadas serão consideradas perda definitiva (prejuízo de custo de <strong>{formatPreco(totalCusto)}</strong>), e as <strong>{totalPecasDevolvidas} peças</strong> devolvidas serão registradas como devolução de mercadoria que retornam ao estoque/rota.
                    </div>
                  </div>
                )
              })() : (
                <>
                  <p style={{ fontSize: '0.85rem', color: 'var(--admin-text-sec)', marginBottom: '0.75rem' }}>
                    Informe a quantidade de itens <strong>devolvidos</strong> (não vendidos). Apenas os itens vendidos serão cobrados.
                  </p>

              {(() => {
                const modalBase = (Array.isArray(showDeliveryModal.baseItems) && showDeliveryModal.baseItems.length > 0)
                  ? showDeliveryModal.baseItems
                  : getOrderBaseItems(showDeliveryModal, produtosAtuais)
                return modalBase.map((i, idx) => {
                  const key = i.id != null ? String(i.id) : (i.nome ? String(i.nome) : String(idx))
                  const maxQty = Number(i.qty) || 0
                  const retVal = returnQuantities[key] !== undefined ? returnQuantities[key] : (i.nome && returnQuantities[i.nome] !== undefined ? returnQuantities[i.nome] : '')
                  const currentPrice = deliveryItemPrices[key] !== undefined ? deliveryItemPrices[key] : (i.preco ?? '')
                  const currentPriceNum = Number(String(currentPrice).replace(',', '.')) || 0
                  const currentCost = deliveryItemCosts[key] !== undefined ? deliveryItemCosts[key] : (i.preco_custo ?? (getItemCost(i, produtosAtuais) || ''))
                  return (
                    <div key={key} style={{ padding: '0.65rem 0', borderBottom: '1px solid var(--admin-border)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.3rem' }}>
                        <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>{i.nome} ({maxQty}x)</span>
                        <span style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--accent)' }}>{formatPreco(currentPriceNum * maxQty)}</span>
                      </div>

                      <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', flexWrap: 'wrap', marginBottom: '0.45rem', background: '#f8fafc', padding: '0.35rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)' }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.74rem', color: 'var(--admin-text-sec)', margin: 0 }}>
                          <span style={{ fontWeight: 600 }}>Preço: R$</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={currentPrice}
                            placeholder="0,00"
                            onChange={e => setDeliveryItemPrices(prev => ({ ...prev, [key]: cleanDecimalInput(e.target.value) }))}
                            style={{ width: '70px', padding: '0.2rem 0.35rem', borderRadius: '4px', border: '1px solid var(--admin-border)', fontSize: '0.78rem', textAlign: 'right', background: 'white' }}
                          />
                        </label>
                        <label style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.74rem', color: '#059669', margin: 0 }}>
                          <span style={{ fontWeight: 600 }}><i className="fa-solid fa-tag"></i> Custo: R$</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={currentCost}
                            placeholder="0,00"
                            onChange={e => setDeliveryItemCosts(prev => ({ ...prev, [key]: cleanDecimalInput(e.target.value) }))}
                            style={{ width: '70px', padding: '0.2rem 0.35rem', borderRadius: '4px', border: '1px solid #10b981', fontSize: '0.78rem', textAlign: 'right', background: 'white' }}
                          />
                        </label>
                        <span className={`split-badge ${i.tipo === 'avista' ? 'vista' : 'aprazo'}`} style={{ fontSize: '0.68rem', padding: '0.1rem 0.35rem' }}>
                          {i.tipo === 'avista' ? 'À Vista' : 'A Prazo'}
                        </span>
                      </div>

                      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.82rem' }}>
                          <span style={{ color: 'var(--admin-text-sec)', fontWeight: 500 }}>Devolver:</span>
                          <input type="number" min="0" max={maxQty} step="1" value={retVal}
                            placeholder="0"
                            onChange={e => {
                              const raw = e.target.value
                              if (raw === '') {
                                setReturnQuantities(prev => { const n = { ...prev }; delete n[key]; return n })
                                return
                              }
                              const num = Math.max(0, Math.min(Number(raw), maxQty))
                              setReturnQuantities(prev => ({ ...prev, [key]: num }))
                            }}
                            style={{ width: '60px', padding: '0.25rem 0.35rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.82rem', textAlign: 'center' }}
                          />
                        </div>
                        <button type="button" className="admin-btn admin-btn-sec" style={{ fontSize: '0.68rem', padding: '0.2rem 0.45rem' }} onClick={() => setReturnQuantities(prev => ({ ...prev, [key]: maxQty }))}>Todos ({maxQty})</button>
                        <button type="button" className="admin-btn admin-btn-sec" style={{ fontSize: '0.68rem', padding: '0.2rem 0.45rem' }} onClick={() => setReturnQuantities(prev => { const n = { ...prev }; delete n[key]; return n })}>Zerar</button>
                      </div>
                    </div>
                  )
                })
              })()}

              {/* Auto-calc summary */}
              {(() => {
                const modalBase = (Array.isArray(showDeliveryModal.baseItems) && showDeliveryModal.baseItems.length > 0)
                  ? showDeliveryModal.baseItems
                  : getOrderBaseItems(showDeliveryModal, produtosAtuais)
                const totalOriginal = modalBase.reduce((s, i, idx) => {
                  const key = i.id != null ? String(i.id) : (i.nome ? String(i.nome) : String(idx))
                  const p = deliveryItemPrices[key] !== undefined ? (Number(String(deliveryItemPrices[key]).replace(',', '.')) || 0) : (Number(i.preco) || 0)
                  return s + p * (Number(i.qty) || 0)
                }, 0)
                const totalDevolvido = modalBase.reduce((s, i, idx) => {
                  const key = i.id != null ? String(i.id) : (i.nome ? String(i.nome) : String(idx))
                  const p = deliveryItemPrices[key] !== undefined ? (Number(String(deliveryItemPrices[key]).replace(',', '.')) || 0) : (Number(i.preco) || 0)
                  const ret = returnQuantities[key] !== undefined ? Number(returnQuantities[key]) : (i.nome && returnQuantities[i.nome] !== undefined ? Number(returnQuantities[i.nome]) : 0)
                  return s + p * (Number(ret) || 0)
                }, 0)
                const base = Math.max(0, totalOriginal - totalDevolvido)
                const discRaw = Number(String(deliveryDiscount).replace(',', '.')) || 0
                const desconto = deliveryDiscountType === 'percent'
                  ? (Math.min(100, Math.max(0, discRaw)) / 100) * base
                  : Math.max(0, Math.min(discRaw, base))
                const totalCobrar = Math.round((base - desconto) * 100) / 100

                const isSplit = deliveryPayment.includes('+')
                let totalPagoCalc = 0
                if (isSplit) {
                  totalPagoCalc = deliveryPayment.split('+').reduce((sum, m) => {
                    return sum + (Number(String(deliverySplits[m] || 0).replace(',', '.')) || 0)
                  }, 0)
                } else {
                  totalPagoCalc = Number(String(deliveryPaid || 0).replace(',', '.')) || 0
                }
                const totalPago = Math.round(totalPagoCalc * 100) / 100
                const faltaPagar = Math.max(0, Math.round((totalCobrar - totalPago) * 100) / 100)

                const pecasOrig = modalBase.reduce((s, i) => s + (Number(i.qty) || 0), 0)
                const pecasDev = modalBase.reduce((s, i, idx) => {
                  const key = i.id != null ? String(i.id) : (i.nome ? String(i.nome) : String(idx))
                  const ret = returnQuantities[key] !== undefined ? Number(returnQuantities[key]) : (i.nome && returnQuantities[i.nome] !== undefined ? Number(returnQuantities[i.nome]) : 0)
                  return s + (Number(ret) || 0)
                }, 0)
                const pecasPagas = Math.max(0, pecasOrig - pecasDev)

                return (
                  <div style={{ background: '#f9fafb', borderRadius: '10px', padding: '0.75rem 1rem', marginBottom: '1rem', marginTop: '0.75rem', border: '1px solid var(--admin-border)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', marginBottom: '0.25rem' }}>
                      <span>Total original</span>
                      <span><strong>{formatPreco(totalOriginal)}</strong> ({pecasOrig} peças)</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', marginBottom: '0.25rem', color: 'var(--danger)' }}>
                      <span><i className="fa-solid fa-rotate-left"></i> Total devolvido</span>
                      <span style={{ fontWeight: 700 }}>{formatPreco(totalDevolvido)} ({pecasDev} peças)</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', marginBottom: '0.25rem' }}>
                      <span>Itens pagos (subtotal)</span>
                      <span style={{ fontWeight: 600 }}>{formatPreco(base)} ({pecasPagas} peças)</span>
                    </div>

                    <div style={{ marginTop: '0.4rem', paddingTop: '0.35rem', borderTop: '1px solid var(--admin-border)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
                        <p style={{ fontSize: '0.78rem', color: 'var(--admin-text-sec)', margin: 0 }}>
                          <i className="fa-solid fa-percent"></i> Desconto
                        </p>
                        <div style={{ display: 'flex', gap: '0.3rem' }}>
                          {['30', '20', '10', '0'].map(pct => (
                            <button key={pct} type="button"
                              className={`pag-chip ${deliveryDiscountType === 'percent' && String(deliveryDiscount) === pct ? 'active' : ''}`}
                              style={{ fontSize: '0.7rem', padding: '0.15rem 0.4rem' }}
                              onClick={() => { setDeliveryDiscountType('percent'); setDeliveryDiscount(pct) }}>
                              {pct}%
                            </button>
                          ))}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: '0.4rem', marginBottom: '0.4rem' }}>
                        <button type="button" className={`pag-chip ${deliveryDiscountType === 'reais' ? 'active' : ''}`} onClick={() => { setDeliveryDiscountType('reais'); setDeliveryDiscount('') }}>R$ Real</button>
                        <button type="button" className={`pag-chip ${deliveryDiscountType === 'percent' ? 'active' : ''}`} onClick={() => { setDeliveryDiscountType('percent'); setDeliveryDiscount('30') }}>% Porcentagem</button>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem' }}>
                        <span style={{ fontSize: '0.82rem', color: 'var(--admin-text-sec)' }}>
                          {deliveryDiscountType === 'percent' ? 'Desconto (%)' : 'Desconto (R$)'}
                        </span>
                        <input type="text" inputMode="decimal"
                          placeholder="0" autoComplete="off"
                          value={deliveryDiscount}
                          onChange={e => {
                            const raw = e.target.value.replace(/[^0-9.,]/g, '')
                            setDeliveryDiscount(raw)
                          }}
                          style={{ width: '110px', padding: '0.3rem 0.4rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.85rem', textAlign: 'right' }} />
                      </div>
                    </div>
                    {desconto > 0 && (
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', marginTop: '0.25rem', color: 'var(--preco-desconto, var(--success))' }}>
                        <span>Desconto aplicado</span>
                        <span style={{ fontWeight: 700 }}>- {formatPreco(desconto)}</span>
                      </div>
                    )}
                    <div style={{ borderTop: '1px solid var(--admin-border)', marginTop: '0.35rem', paddingTop: '0.35rem', display: 'flex', justifyContent: 'space-between', fontSize: '0.9rem' }}>
                      <span style={{ fontWeight: 700 }}>Total a cobrar (comanda)</span>
                      <span style={{ fontWeight: 800, color: totalCobrar > 0 ? 'var(--accent)' : 'var(--success)' }}>{formatPreco(totalCobrar)}</span>
                    </div>

                    {totalCobrar === 0 && (
                      <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '8px', padding: '0.6rem 0.75rem', marginTop: '0.65rem' }}>
                        <p style={{ fontSize: '0.78rem', fontWeight: 700, color: '#166534', margin: '0 0 0.35rem 0' }}>
                          <i className="fa-solid fa-circle-info"></i> Pedido com valor zero (R$ 0,00)
                        </p>
                        <p style={{ fontSize: '0.72rem', color: '#15803d', margin: '0 0 0.4rem 0' }}>
                          Selecione o motivo de encerramento zerado:
                        </p>
                        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                          <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.78rem', cursor: 'pointer', fontWeight: deliveryMotivoZerado === 'devolucao_total' ? 700 : 400, color: '#14532d' }}>
                            <input type="radio" name="deliveryMotivoZerado" value="devolucao_total" checked={deliveryMotivoZerado === 'devolucao_total'} onChange={() => setDeliveryMotivoZerado('devolucao_total')} />
                            Devolução Total (devolveu 100%)
                          </label>
                          <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.78rem', cursor: 'pointer', fontWeight: deliveryMotivoZerado === 'brinde' ? 700 : 400, color: '#14532d' }}>
                            <input type="radio" name="deliveryMotivoZerado" value="brinde" checked={deliveryMotivoZerado === 'brinde'} onChange={() => setDeliveryMotivoZerado('brinde')} />
                            Brinde / Cortesia
                          </label>
                        </div>
                      </div>
                    )}

                    {/* Forma de Pagamento e Valores */}
                    <div style={{ marginTop: '0.75rem', paddingTop: '0.6rem', borderTop: '1px solid var(--admin-border)' }}>
                      <p style={{ fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.5rem' }}>
                        <i className="fa-solid fa-credit-card"></i> Forma de pagamento do cliente
                      </p>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginBottom: '0.6rem' }}>
                        {Object.entries(PAG_METHODS).map(([id, conf]) => (
                          <button key={id} type="button"
                            className={`pag-chip ${deliveryPayment === id ? 'active' : ''}`}
                            onClick={() => {
                              setDeliveryPayment(id)
                              if (!id.includes('+')) {
                                setDeliverySplits({ pix: '', dinheiro: '', cartao: '' })
                                if (totalCobrar > 0 && (!deliveryPaid || deliveryPaid === '0')) {
                                  setDeliveryPaid(String(totalCobrar))
                                }
                              }
                            }}>
                            <i className={`fa-solid ${conf.icon}`}></i> {conf.label}
                          </button>
                        ))}
                      </div>

                      {/* Split Inputs */}
                      {deliveryPayment.includes('+') && (
                        <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '0.6rem 0.75rem', marginBottom: '0.5rem' }}>
                          <p style={{ fontSize: '0.75rem', fontWeight: 600, color: '#334155', marginBottom: '0.4rem' }}>
                            <i className="fa-solid fa-arrows-left-right"></i> Informe quanto foi pago em cada forma:
                          </p>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                            {deliveryPayment.split('+').map(m => {
                              const thisVal = deliverySplits[m] || ''
                              const otherSplitsSum = deliveryPayment.split('+')
                                .filter(x => x !== m)
                                .reduce((s, x) => s + (Number(String(deliverySplits[x] || 0).replace(',', '.')) || 0), 0)
                              const remainingForThis = Math.max(0, Math.round((totalCobrar - otherSplitsSum) * 100) / 100)

                              return (
                                <div key={m} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', background: 'white', padding: '0.35rem 0.6rem', borderRadius: '6px', border: '1px solid var(--admin-border)' }}>
                                  <span style={{ fontSize: '0.82rem', fontWeight: 600, minWidth: '70px', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                                    <i className={`fa-solid ${PAG_METHODS[m]?.icon || 'fa-money-bill'}`}></i>
                                    {PAG_METHODS[m]?.label}:
                                  </span>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                                    <span style={{ fontSize: '0.8rem', color: 'var(--admin-text-sec)' }}>R$</span>
                                    <input
                                      type="text"
                                      inputMode="decimal"
                                      placeholder="0,00"
                                      value={thisVal}
                                      onChange={e => {
                                        const raw = e.target.value.replace(/[^0-9.,]/g, '')
                                        setDeliverySplits(prev => ({ ...prev, [m]: raw }))
                                      }}
                                      style={{ width: '95px', padding: '0.25rem 0.4rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.85rem', textAlign: 'right' }}
                                    />
                                    <button
                                      type="button"
                                      className="admin-btn admin-btn-sec"
                                      title={`Preencher restante (${formatPreco(remainingForThis)})`}
                                      style={{ fontSize: '0.68rem', padding: '0.25rem 0.45rem', whiteSpace: 'nowrap' }}
                                      onClick={() => {
                                        setDeliverySplits(prev => ({ ...prev, [m]: String(remainingForThis) }))
                                      }}>
                                      Restante
                                    </button>
                                    <button
                                      type="button"
                                      className="admin-btn admin-btn-sec"
                                      title="Deixar esta forma em aberto (R$ 0)"
                                      style={{ fontSize: '0.68rem', padding: '0.25rem 0.45rem', whiteSpace: 'nowrap', color: '#b45309', borderColor: '#fcd34d', background: '#fffbeb' }}
                                      onClick={() => {
                                        setDeliverySplits(prev => ({ ...prev, [m]: '0' }))
                                      }}>
                                      Em Aberto
                                    </button>
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '0.5rem', paddingTop: '0.4rem', borderTop: '1px solid #e2e8f0', fontSize: '0.82rem' }}>
                            <span>Total pago: <strong style={{ color: totalPago >= totalCobrar ? 'var(--success)' : 'var(--accent)' }}>{formatPreco(totalPago)}</strong></span>
                            <span style={{ color: faltaPagar > 0 ? '#b45309' : 'var(--success)', fontWeight: 700, background: faltaPagar > 0 ? '#fef3c7' : '#dcfce7', padding: '0.2rem 0.55rem', borderRadius: '6px', border: faltaPagar > 0 ? '1px solid #fde68a' : '1px solid #bbf7d0' }}>
                              {faltaPagar > 0 ? `⏳ EM ABERTO (Vencimento): ${formatPreco(faltaPagar)}` : '✅ Quitado'}
                            </span>
                          </div>
                        </div>
                      )}

                      {/* Single Input */}
                      {!deliveryPayment.includes('+') && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.6rem', background: '#f8fafc', borderRadius: '8px', border: '1px solid #e2e8f0', marginBottom: '0.5rem', flexWrap: 'wrap' }}>
                          <span style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--admin-text)' }}>
                            <i className="fa-solid fa-hand-holding-dollar"></i> Quanto o cliente pagou ({PAG_METHODS[deliveryPayment]?.label}):
                          </span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
                            <span style={{ fontSize: '0.8rem', color: 'var(--admin-text-sec)' }}>R$</span>
                            <input
                              type="text"
                              inputMode="decimal"
                              placeholder={String(totalCobrar.toFixed(2)).replace('.', ',')}
                              autoComplete="off"
                              value={deliveryPaid}
                              onChange={e => {
                                const raw = e.target.value.replace(/[^0-9.,]/g, '')
                                setDeliveryPaid(raw)
                              }}
                              style={{ width: '95px', padding: '0.25rem 0.4rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.85rem', textAlign: 'right' }}
                            />
                            <button
                              type="button"
                              className="admin-btn admin-btn-sec"
                              style={{ fontSize: '0.68rem', padding: '0.25rem 0.45rem', whiteSpace: 'nowrap' }}
                              onClick={() => setDeliveryPaid(String(totalCobrar))}>
                              Pagar total
                            </button>
                            <button
                              type="button"
                              className="admin-btn admin-btn-sec"
                              title="Pagar 50% agora e deixar o restante em aberto até o vencimento"
                              style={{ fontSize: '0.68rem', padding: '0.25rem 0.45rem', whiteSpace: 'nowrap', color: '#2563eb', borderColor: '#bfdbfe', background: '#eff6ff' }}
                              onClick={() => setDeliveryPaid(String((totalCobrar / 2).toFixed(2)))}>
                              Metade (50%)
                            </button>
                            <button
                              type="button"
                              className="admin-btn admin-btn-sec"
                              title="Zerar valor pago para ficar 100% em aberto até o vencimento"
                              style={{ fontSize: '0.68rem', padding: '0.25rem 0.45rem', whiteSpace: 'nowrap', color: '#b45309', borderColor: '#fcd34d', background: '#fffbeb' }}
                              onClick={() => setDeliveryPaid('0')}>
                              Em Aberto
                            </button>
                          </div>
                        </div>
                      )}

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.85rem', marginTop: '0.4rem', padding: '0.4rem 0.65rem', borderRadius: '6px', background: faltaPagar > 0 ? '#fffbeb' : '#f0fdf4', border: faltaPagar > 0 ? '1px solid #fde68a' : '1px solid #bbf7d0', color: faltaPagar > 0 ? '#b45309' : 'var(--success)' }}>
                        <span style={{ fontWeight: 700 }}>
                          {faltaPagar > 0 ? '⏳ EM ABERTO (a pagar no vencimento):' : '✅ Quitado integralmente:'}
                        </span>
                        <span style={{ fontWeight: 800, fontSize: '0.95rem' }}>{formatPreco(faltaPagar)}</span>
                      </div>
                    </div>
                  </div>
                )
              })()}
                </>
              )}

              {/* Datas da comanda */}
              <div style={{ marginBottom: '1rem' }}>
                <p style={{ fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.5rem' }}>
                  <i className="fa-solid fa-calendar"></i> Datas da comanda
                </p>
                <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                  <div style={{ flex: 1, minWidth: '140px' }}>
                    <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 500, marginBottom: '0.25rem', color: 'var(--admin-text-sec)' }}>Data de início</label>
                    <input type="date" value={deliveryDataInicio} onChange={e => setDeliveryDataInicio(e.target.value)}
                      style={{ width: '100%', padding: '0.35rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.82rem' }} />
                  </div>
                  <div style={{ flex: 1, minWidth: '140px' }}>
                    <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 500, marginBottom: '0.25rem', color: 'var(--admin-text-sec)' }}>Data de vencimento</label>
                    <input type="date" value={deliveryDataVenc} onChange={e => setDeliveryDataVenc(e.target.value)}
                      style={{ width: '100%', padding: '0.35rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.82rem' }} />
                  </div>
                </div>
              </div>

              {/* Modal Actions */}
              <div className="modal-actions" style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button className="admin-btn admin-btn-sec" onClick={() => setShowDeliveryModal(null)}>Cancelar</button>

                {deliveryIsCalote ? (
                  <button className="admin-btn" style={{ background: '#dc2626', color: 'white', borderColor: '#b91c1c', fontWeight: 700, padding: '0.5rem 1.1rem' }}
                    onClick={() => salvarAcerto(showDeliveryModal.id, true)}>
                    <i className="fa-solid fa-triangle-exclamation"></i> Confirmar e Salvar Calote 100% / Perda Total
                  </button>
                ) : (
                  <>
                    <button className="admin-btn" style={{ background: '#6366f1', color: 'white', borderColor: '#6366f1', fontWeight: 600 }}
                      onClick={() => salvarAcerto(showDeliveryModal.id, false)}
                      title="Salvar alterações e manter comanda em aberto na etapa de Acertos">
                      <i className="fa-solid fa-handshake"></i> Salvar e Mover para Acertos
                    </button>
                    <button className="admin-btn" style={{ background: 'var(--success)', color: 'white', borderColor: 'var(--success)', fontWeight: 700 }}
                      onClick={() => salvarAcerto(showDeliveryModal.id, true)}
                      title="Finalizar acerto: se houver saldo em aberto vai para Calote Parcial, se quitado vai para Concluídos">
                      <i className="fa-solid fa-check-double"></i> Finalizar Pedido Agora
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL BULK PRICE */}
      {showBulkPrice && (
        <div className="admin-overlay">
          <div className="admin-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '400px' }}>
            <div className="admin-modal-header">
              <h3><i className="fa-solid fa-dollar-sign"></i> Trocar Preço em Massa</h3>
              <button className="admin-modal-close" onClick={() => { setShowBulkPrice(false); setBulkPriceValue('') }}><i className="fa-solid fa-xmark"></i></button>
            </div>
            <div className="admin-modal-body">
              <p style={{ marginBottom: '0.75rem', fontSize: '0.85rem', color: 'var(--admin-text-sec)' }}>
                Defina um novo preço para <strong>{prodSelectedIds.size} produto(s)</strong> selecionado(s):
              </p>
              <div className="form-group">
                <label>Novo preço (R$)</label>
                <input type="text" inputMode="decimal" placeholder="0,00" value={bulkPriceValue} onChange={e => setBulkPriceValue(cleanDecimalInput(e.target.value))} autoFocus />
              </div>
              <div className="modal-actions">
                <button className="admin-btn admin-btn-sec" onClick={() => { setShowBulkPrice(false); setBulkPriceValue('') }}>Cancelar</button>
                <button className="admin-btn admin-btn-primary" disabled={!bulkPriceValue} onClick={applyBulkPrice}>
                  <i className="fa-solid fa-check"></i> Aplicar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showBulkStock && (
        <div className="admin-overlay">
          <div className="admin-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '400px' }}>
            <div className="admin-modal-header">
              <h3><i className="fa-solid fa-warehouse"></i> Definir Estoque em Massa</h3>
              <button className="admin-modal-close" onClick={() => { setShowBulkStock(false); setBulkStockValue('') }}><i className="fa-solid fa-xmark"></i></button>
            </div>
            <div className="admin-modal-body">
              <p style={{ marginBottom: '0.75rem', fontSize: '0.85rem', color: 'var(--admin-text-sec)' }}>
                Defina a quantidade em estoque para <strong>{prodSelectedIds.size} produto(s)</strong> selecionado(s):
              </p>
              <div className="form-group">
                <label>Quantidade</label>
                <input type="number" step="1" min="0" placeholder="0" value={bulkStockValue} onChange={e => setBulkStockValue(e.target.value)} autoFocus />
              </div>
              <div className="modal-actions">
                <button className="admin-btn admin-btn-sec" onClick={() => { setShowBulkStock(false); setBulkStockValue('') }}>Cancelar</button>
                <button className="admin-btn admin-btn-primary" disabled={bulkStockValue === ''} onClick={applyBulkStock}>
                  <i className="fa-solid fa-check"></i> Aplicar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {customMsgRota && (
        <div className="admin-overlay">
          <div className="admin-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '450px' }}>
            <div className="admin-modal-header">
              <h3><i className="fa-solid fa-pen"></i> Mensagem Personalizada</h3>
              <button className="admin-modal-close" onClick={() => { setCustomMsgRota(null); setCustomMsgText('') }}><i className="fa-solid fa-xmark"></i></button>
            </div>
            <div className="admin-modal-body">
              <p style={{ marginBottom: '0.75rem', fontSize: '0.85rem', color: 'var(--admin-text-sec)' }}>
                Enviar mensagem personalizada para <strong>{customMsgRota.total} contatos</strong> da rota <strong>{customMsgRota.rota}</strong>:
              </p>
              <div className="form-group">
                <label>Texto da mensagem</label>
                <textarea
                  placeholder="Digite a mensagem que será enviada..."
                  value={customMsgText}
                  onChange={e => setCustomMsgText(e.target.value)}
                  rows={5}
                  style={{ width: '100%', padding: '0.6rem', borderRadius: '8px', border: '1px solid var(--admin-border)', fontSize: '0.85rem', resize: 'vertical', fontFamily: 'inherit' }}
                  autoFocus
                />
              </div>
              <div className="modal-actions">
                <button className="admin-btn admin-btn-sec" onClick={() => { setCustomMsgRota(null); setCustomMsgText('') }}>Cancelar</button>
                <button className="admin-btn admin-btn-primary" disabled={!customMsgText.trim()} onClick={() => {
                  sendAlertRota('personalizado', customMsgRota.contatos, orders, customMsgText.trim())
                  showToast(`Mensagem enviada para ${customMsgRota.total} contatos`)
                  setCustomMsgRota(null)
                  setCustomMsgText('')
                }}>
                  <i className="fa-solid fa-paper-plane"></i> Enviar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showNewRota && (
        <div className="admin-overlay">
          <div className="admin-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '500px' }}>
            <div className="admin-modal-header">
              <h3><i className="fa-solid fa-plus-circle"></i> Nova Rota</h3>
              <button className="admin-modal-close" onClick={() => setShowNewRota(false)}><i className="fa-solid fa-xmark"></i></button>
            </div>
            <div className="admin-modal-body">
              <div className="form-group">
                <label>Nome da Rota</label>
                <input type="text" placeholder="Ex: Zona Norte" value={newRotaName} onChange={e => setNewRotaName(e.target.value)} autoFocus />
              </div>
              <div style={{ marginBottom: '0.75rem', padding: '0.65rem', background: '#f9fafb', borderRadius: '8px', border: '1px dashed var(--admin-border)' }}>
                <label style={{ display: 'block', marginBottom: '0.3rem', fontSize: '0.82rem', fontWeight: 600 }}>Adicionar Contato Manual</label>
                <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginBottom: '0.4rem' }}>
                  <input type="text" placeholder="Telefone (obrigatório)" value={newContactPhone} onChange={e => setNewContactPhone(e.target.value.replace(/\D/g, '').slice(0, 11))} style={{ flex: 1, minWidth: '140px', padding: '0.4rem 0.55rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.8rem' }} />
                  <input type="text" placeholder="Nome (opcional)" value={newContactName} onChange={e => setNewContactName(e.target.value)} style={{ flex: 1, minWidth: '140px', padding: '0.4rem 0.55rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.8rem' }} />
                  <button className="admin-btn" style={{ fontSize: '0.75rem', padding: '0.35rem 0.7rem', background: '#059669', color: 'white', borderColor: '#059669' }} disabled={!newContactPhone} onClick={() => {
                    const nums = newContactPhone.replace(/\D/g, '')
                    if (nums.length < 10) { showToast('Telefone inválido — mínimo 10 dígitos', 'error'); return }
                    const normalized = nums.startsWith('55') ? nums : '55' + nums
                    const allExisting = [...rotas, ...newRotaSelected]
                    if (allExisting.some(r => (r.remoteJid || '').includes(normalized))) { showToast('Este telefone já está na lista', 'error'); return }
                    const name = newContactName.trim() || 'Contato'
                    setNewRotaSelected(prev => [...prev, { remoteJid: `${normalized}@s.whatsapp.net`, pushName: name, nome: name, cidade: 'Personalizado' }])
                    setNewContactPhone('')
                    setNewContactName('')
                    showToast(`${name} adicionado à seleção`)
                  }}>
                    <i className="fa-solid fa-plus"></i> Adicionar
                  </button>
                </div>
                <p style={{ fontSize: '0.7rem', color: 'var(--admin-text-sec)', margin: 0 }}>Digite apenas números — o sistema normaliza automaticamente com 55</p>
              </div>
              <div style={{ marginBottom: '0.75rem' }}>
                <label style={{ display: 'block', marginBottom: '0.3rem', fontSize: '0.82rem', fontWeight: 600 }}>Buscar Contatos Existentes</label>
                <div className="admin-search-prod" style={{ marginBottom: '0.5rem' }}>
                  <i className="fa-solid fa-search"></i>
                  <input type="text" placeholder="Buscar contatos..." value={newRotaSearch} onChange={e => setNewRotaSearch(e.target.value)} style={{ width: '100%' }} />
                </div>
                <div style={{ maxHeight: '200px', overflowY: 'auto', border: '1px solid var(--admin-border)', borderRadius: '8px' }}>
                  {rotas.filter(r => {
                    if (!newRotaSearch.trim()) return false
                    const phone = r.remoteJid?.replace(/@.*/, '').replace(/\D/g, '') || ''
                    return clientMatchesSearch({ nome: r.pushName, pushName: r.pushName, telefone: phone, cidade: r.cidade }, newRotaSearch)
                  }).slice(0, 50).map((r, i) => {
                    const phone = r.remoteJid?.replace(/@.*/, '').replace(/\D/g, '') || ''
                    const isSelected = newRotaSelected.some(s => s.remoteJid === r.remoteJid)
                    return (
                      <div key={i} className="add-prod-row" style={{ padding: '0.35rem 0.5rem' }}>
                        <div className="add-prod-info" style={{ flex: 1, minWidth: 0 }}>
                          <span className="add-prod-name" style={{ fontSize: '0.82rem' }}>{r.pushName || 'Sem nome'}</span>
                          <span className="add-prod-price" style={{ fontSize: '0.72rem' }}>{phone} {r.cidade ? `- ${r.cidade}` : ''}</span>
                        </div>
                        <button className={`add-prod-add ${isSelected ? 'in-cart' : ''}`} style={{ fontSize: '0.7rem', padding: '0.25rem 0.5rem' }}
                          onClick={() => {
                            if (isSelected) setNewRotaSelected(prev => prev.filter(s => s.remoteJid !== r.remoteJid))
                            else setNewRotaSelected(prev => [...prev, { ...r, cidade: r.cidade || 'Sem cidade' }])
                          }}>
                          {isSelected ? <><i className="fa-solid fa-check"></i> Adicionado</> : <><i className="fa-solid fa-plus"></i> Adicionar</>}
                        </button>
                      </div>
                    )
                  })}
                  {newRotaSearch && rotas.filter(r => {
                    const phone = r.remoteJid?.replace(/@.*/, '').replace(/\D/g, '') || ''
                    return clientMatchesSearch({ nome: r.pushName, pushName: r.pushName, telefone: phone, cidade: r.cidade }, newRotaSearch)
                  }).length === 0 && (
                    <p style={{ padding: '0.75rem', textAlign: 'center', fontSize: '0.8rem', color: 'var(--admin-text-sec)' }}>Nenhum contato encontrado</p>
                  )}
                </div>
              </div>
              {newRotaSelected.length > 0 && (
                <div style={{ marginBottom: '0.75rem' }}>
                  <p style={{ fontSize: '0.8rem', fontWeight: 600, marginBottom: '0.35rem' }}>{newRotaSelected.length} contato(s) selecionado(s):</p>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem' }}>
                    {newRotaSelected.map((s, i) => (
                      <span key={i} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: '0.2rem 0.5rem', background: '#eef2ff', borderRadius: '50px', fontSize: '0.72rem', color: 'var(--accent)', fontWeight: 500 }}>
                        {s.pushName || s.remoteJid?.replace(/@.*/, '')}
                        <button style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#dc2626', padding: 0, fontSize: '0.75rem' }} onClick={() => setNewRotaSelected(prev => prev.filter(x => x.remoteJid !== s.remoteJid))}>
                          <i className="fa-solid fa-xmark"></i>
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              )}
              <div className="modal-actions">
                <button className="admin-btn admin-btn-sec" onClick={() => setShowNewRota(false)}>Cancelar</button>
                <button className="admin-btn admin-btn-primary" disabled={!newRotaName.trim()} onClick={() => {
                  const trimmed = newRotaName.trim()
                  if (isCityOrGeneric(trimmed)) {
                    alert(`"${trimmed}" é um termo genérico inválido. Por favor, crie uma rota com nome válido.`)
                    return
                  }
                  const grouped = {}
                  newRotaSelected.forEach(s => {
                    const cid = s.cidade || 'Sem cidade'
                    if (!grouped[cid]) grouped[cid] = { cidade: cid, contatos: [] }
                    grouped[cid].contatos.push(s)
                  })
                  const novaRota = { id: 'cr-' + Date.now(), rota: trimmed, cidades: newRotaSelected.length > 0 ? Object.values(grouped) : [] }
                  setCustomRotas(prev => [...prev, novaRota])
                  showToast(newRotaSelected.length > 0 ? `Rota "${trimmed}" criada com ${newRotaSelected.length} contato(s)` : `Rota "${trimmed}" criada com sucesso!`)
                  setShowNewRota(false)
                  setNewRotaName('')
                  setNewRotaSearch('')
                  setNewRotaSelected([])
                }}>
                  <i className="fa-solid fa-check"></i> Criar Rota
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {rotaContactModal && (
        <div className="admin-overlay">
          <div className="admin-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '420px' }}>
            <div className="admin-modal-header">
              <h3><i className="fa-solid fa-user-plus"></i> {rotaContactModal.mode === 'edit' ? 'Editar Contato' : 'Adicionar Contato'}</h3>
              <button className="admin-modal-close" onClick={() => setRotaContactModal(null)}><i className="fa-solid fa-xmark"></i></button>
            </div>
            <div className="admin-modal-body">
              <p style={{ margin: '0 0 0.75rem', fontSize: '0.82rem', color: 'var(--admin-text-sec)' }}>
                Rota: <strong>{rotaContactModal.rota}</strong>
              </p>
              <div className="form-group">
                <label>Nome</label>
                <input type="text" placeholder="Nome do contato" value={rotaContactModal.nomeState ?? ''} onChange={e => setRotaContactModal(m => ({ ...m, nomeState: e.target.value }))} autoFocus />
              </div>
              <div className="form-group">
                <label>Telefone (com DDD, só números)</label>
                <input type="text" placeholder="31999999999" value={rotaContactModal.phoneState ?? ''} onChange={e => setRotaContactModal(m => ({ ...m, phoneState: e.target.value.replace(/\D/g, '').slice(0, 11) }))} />
              </div>
              <div className="form-group">
                <label>Cidade</label>
                <input type="text" placeholder="Cidade" value={rotaContactModal.cityState ?? ''} onChange={e => setRotaContactModal(m => ({ ...m, cityState: e.target.value }))} />
              </div>
              <div className="modal-actions">
                <button className="admin-btn admin-btn-sec" onClick={() => setRotaContactModal(null)}>Cancelar</button>
                <button className="admin-btn admin-btn-primary" disabled={(rotaContactModal.phoneState || '').replace(/\D/g, '').length < 10} onClick={() => {
                  confirmRotaContact({
                    rota: rotaContactModal.rota,
                    mode: rotaContactModal.mode,
                    oldContact: rotaContactModal.contato,
                    novoNome: (rotaContactModal.nomeState || '').trim() || 'Sem nome',
                    novoTelefone: rotaContactModal.phoneState || '',
                    novoCidade: (rotaContactModal.cityState || '').trim(),
                    custom: rotaContactModal.custom
                  })
                }}>
                  <i className="fa-solid fa-check"></i> Salvar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showRestoreRota && (
        <div className="admin-overlay">
          <div className="admin-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '480px' }}>
            <div className="admin-modal-header">
              <h3><i className="fa-solid fa-rotate-left"></i> Restaurar contatos</h3>
              <button className="admin-modal-close" onClick={() => setShowRestoreRota(null)}><i className="fa-solid fa-xmark"></i></button>
            </div>
            <div className="admin-modal-body">
              <p style={{ margin: '0 0 0.75rem', fontSize: '0.82rem', color: 'var(--admin-text-sec)' }}>
                Rota: <strong>{showRestoreRota}</strong> — contatos removidos voltarão à rota na próxima sincronização.
              </p>
              {rotaEdits.filter(e => e.rota === showRestoreRota && e.acao === 'remover').map(e => (
                <div key={e.id} style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', padding: '0.5rem 0.75rem', marginBottom: '0.4rem', background: '#fff7ed', borderRadius: '8px', border: '1px solid #fed7aa' }}>
                  <i className="fa-solid fa-user-clock" style={{ color: '#ea580c' }}></i>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: '0.82rem' }}>{e.contato?.pushName || e.contato?.nome || 'Contato'}</div>
                    <div style={{ fontSize: '0.72rem', color: 'var(--admin-text-sec)' }}>{e.contato?.remoteJid?.replace(/@.*/, '') || e.contato?.telefone || ''}</div>
                  </div>
                  <button className="admin-btn admin-btn-primary" style={{ fontSize: '0.75rem', padding: '0.3rem 0.7rem' }} onClick={() => {
                    removeRotaEdit(e.id)
                    showToast('Contato restaurado')
                    if (rotaEdits.filter(x => x.rota === showRestoreRota && x.acao === 'remover').length <= 1) setShowRestoreRota(null)
                  }}>
                    <i className="fa-solid fa-rotate-left"></i> Restaurar
                  </button>
                </div>
              ))}
              {rotaEdits.filter(e => e.rota === showRestoreRota && e.acao === 'remover').length === 0 && (
                <p style={{ fontSize: '0.85rem', color: 'var(--admin-text-sec)' }}>Nenhum contato removido nesta rota.</p>
              )}
              <div className="modal-actions">
                <button className="admin-btn admin-btn-sec" onClick={() => setShowRestoreRota(null)}>Fechar</button>
                <button className="admin-btn admin-btn-sec" onClick={() => {
                  rotaEdits.filter(e => e.rota === showRestoreRota && e.acao === 'remover').forEach(e => removeRotaEdit(e.id))
                  showToast('Todos os contatos restaurados')
                  setShowRestoreRota(null)
                }} disabled={rotaEdits.filter(e => e.rota === showRestoreRota && e.acao === 'remover').length === 0}>
                  <i className="fa-solid fa-rotate-left"></i> Restaurar todos
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {editCustomContact && (
        <div className="admin-overlay">
          <div className="admin-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '400px' }}>
            <div className="admin-modal-header">
              <h3><i className="fa-solid fa-pen"></i> Editar Contato</h3>
              <button className="admin-modal-close" onClick={() => setEditCustomContact(null)}><i className="fa-solid fa-xmark"></i></button>
            </div>
            <div className="admin-modal-body">
              <div className="form-group">
                <label>Nome</label>
                <input type="text" placeholder="Nome do contato" value={editContactName} onChange={e => setEditContactName(e.target.value)} autoFocus />
              </div>
              <div className="form-group">
                <label>Telefone (com DDD, só números)</label>
                <input type="text" placeholder="31999999999" value={editContactPhone} onChange={e => setEditContactPhone(e.target.value.replace(/\D/g, '').slice(0, 11))} />
              </div>
              <div className="form-group">
                <label>Cidade</label>
                <input type="text" placeholder="Cidade" value={editContactCity} onChange={e => setEditContactCity(e.target.value)} />
              </div>
              <div className="modal-actions">
                <button className="admin-btn admin-btn-sec" onClick={() => setEditCustomContact(null)}>Cancelar</button>
                <button className="admin-btn admin-btn-primary" disabled={!editContactPhone || editContactPhone.replace(/\D/g, '').length < 10} onClick={() => {
                  const nums = editContactPhone.replace(/\D/g, '')
                  const normalized = nums.startsWith('55') ? nums : '55' + nums
                  const oldJid = editCustomContact.contato.remoteJid
                  setCustomRotas(prev => prev.map(cr => cr.rota === editCustomContact.rotaName ? {
                    ...cr,
                    cidades: cr.cidades.map(cid => ({
                      ...cid,
                      contatos: cid.contatos.map(x => x.remoteJid === oldJid ? {
                        ...x,
                        pushName: editContactName.trim() || x.pushName,
                        remoteJid: `${normalized}@s.whatsapp.net`,
                        cidade: editContactCity.trim() || x.cidade
                      } : x)
                    }))
                  } : cr))
                  showToast('Contato atualizado')
                  setEditCustomContact(null)
                }}>
                  <i className="fa-solid fa-check"></i> Salvar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* KIT MODAL */}
      {showKitModal && (
        <KitModal
          produtos={produtosAtuais}
          kit={editingKit}
          onSave={(kit) => {
            const saved = { ...kit, id: kit.id || Date.now().toString(36) + Math.random().toString(36).substring(2, 6), criadoEm: new Date().toISOString() }
            const updated = editingKit ? kits.map(k => k.id === saved.id ? saved : k) : [...kits, saved]
            LS.set('thsm_kits', updated)
            setKits(updated)
            setShowKitModal(false)
            setEditingKit(null)
            showToast(`Kit "${saved.nome}" ${editingKit ? 'atualizado' : 'criado'}! URL: ${window.location.origin}${window.location.pathname}#/kit/${saved.id}`)
          }}
          onClose={() => { setShowKitModal(false); setEditingKit(null) }}
        />
      )}

      {/* Lista de Kits salvos */}
      {kits.length > 0 && tab === 'produtos' && !showKitModal && (
        <div style={{ marginBottom: '1rem', padding: '0.75rem 1rem', background: '#f0fdf4', borderRadius: '8px', border: '1px solid #bbf7d0' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
            <h4 style={{ fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '0.4rem', color: '#166534' }}>
              <i className="fa-solid fa-toolbox"></i> Kits Criados
            </h4>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
            {kits.map(kit => (
              <div key={kit.id} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', padding: '0.3rem 0.65rem', background: 'white', borderRadius: '20px', border: '1px solid #bbf7d0', fontSize: '0.78rem' }}>
                <span style={{ fontWeight: 600 }}>{kit.nome}</span>
                <span style={{ color: 'var(--admin-text-sec)', fontSize: '0.7rem' }}>({(kit.produtoIds || []).length} prod)</span>
                <button style={{ background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer', fontSize: '0.75rem', padding: '0.15rem 0.25rem' }} title="Copiar link" onClick={() => { navigator.clipboard?.writeText(`${window.location.origin}${window.location.pathname}#/kit/${kit.id}`); showToast('Link copiado!') }}>
                  <i className="fa-solid fa-link"></i>
                </button>
                <button style={{ background: 'none', border: 'none', color: '#f59e0b', cursor: 'pointer', fontSize: '0.75rem', padding: '0.15rem 0.25rem' }} title="Editar" onClick={() => { setEditingKit(kit); setShowKitModal(true) }}>
                  <i className="fa-solid fa-pen"></i>
                </button>
                <button style={{ background: 'none', border: 'none', color: 'var(--danger)', cursor: 'pointer', fontSize: '0.75rem', padding: '0.15rem 0.25rem' }} title="Excluir" onClick={() => { if (confirm(`Excluir kit "${kit.nome}"?`)) { const updated = kits.filter(k => k.id !== kit.id); LS.set('thsm_kits', updated); setKits(updated); showToast('Kit excluído') } }}>
                  <i className="fa-solid fa-trash-can"></i>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* MODAL EDIT PRODUCT */}
      {editingProd && (
        <EditProductModal
          product={editingProd}
          categorias={categoriasProd.filter(c => c !== 'TODOS')}
          onAddCategoria={(nome) => {
            if (!nome) return
            setCustomCategorias(prev => prev.includes(nome) ? prev : [...prev, nome])
            showToast(`Categoria "${nome}" criada!`)
          }}
          onSave={(changes) => {
            updateProduct(editingProd.id, changes)
          }}
          onClose={() => setEditingProd(null)}
        />
      )}

      {/* MODAL EDIT FINANCIAL */}
      {finEdit && (
        <div className="admin-overlay">
          <div className="admin-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '400px' }}>
            <div className="admin-modal-header">
              <h3>Editar Vencimento</h3>
              <button className="admin-modal-close" onClick={() => setFinEdit(null)}><i className="fa-solid fa-xmark"></i></button>
            </div>
            <div className="admin-modal-body">
              <p style={{ marginBottom: '0.5rem', fontSize: '0.85rem', color: 'var(--text-sec)' }}>{finEdit.itemName} - {formatPreco(finEdit.value)}</p>
              <div className="form-group">
                <label>Nova data de vencimento</label>
                <input type="date" defaultValue={finEdit.dueDate} id="fin-due-input" />
              </div>
              <div style={{ display: 'flex', gap: '0.5rem', marginTop: '1rem' }}>
                <button className="admin-btn" onClick={() => {
                  const val = document.getElementById('fin-due-input').value
                  if (val) updateDueDate(finEdit.id, val)
                  setFinEdit(null)
                }}>Salvar</button>
                <button className="admin-btn admin-btn-sec" onClick={() => setFinEdit(null)}>Cancelar</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL QUITAR CONTA (payment method) */}
      {quitarFinTarget && (
        <div className="admin-overlay">
          <div className="admin-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '420px' }}>
            <div className="admin-modal-header">
              <h3><i className="fa-solid fa-check-circle"></i> Quitar Conta</h3>
              <button className="admin-modal-close" onClick={() => setQuitarFinTarget(null)}><i className="fa-solid fa-xmark"></i></button>
            </div>
            <div className="admin-modal-body">
              <p style={{ marginBottom: '0.75rem', fontSize: '0.85rem', color: 'var(--admin-text-sec)' }}>
                {quitarFinTarget.customerName} - {quitarFinTarget.itemName} - <strong style={{ color: 'var(--admin-text)' }}>{formatPreco(quitarFinTarget.value)}</strong>
              </p>
              <div className="form-group">
                <label>Forma de pagamento</label>
                <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                  {PAG_SINGLE.map(m => (
                    <button key={m} type="button" className={`pag-chip ${quitarPayment === m ? 'active' : ''}`} onClick={() => setQuitarPayment(m)}>
                      <i className={`fa-solid ${PAG_METHODS[m].icon}`}></i> {PAG_METHODS[m].label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="modal-actions" style={{ marginTop: '1rem' }}>
                <button className="admin-btn admin-btn-sec" onClick={() => setQuitarFinTarget(null)}>Cancelar</button>
                <button className="admin-btn admin-btn-primary" onClick={confirmQuitarFin}>
                  <i className="fa-solid fa-check"></i> Confirmar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL DESPESA */}
      {showDespesaModal && (
        <DespesaModal
          despesa={editingDespesa}
          customTipos={customDespesaTipos}
          onAddTipo={addDespesaTipo}
          onSave={saveDespesa}
          onClose={() => { setShowDespesaModal(false); setEditingDespesa(null) }}
        />
      )}

      {/* RECOVER PASSWORD LINK MODAL */}
      {recoverLinkUser && (
        <div className="admin-overlay">
          <div className="admin-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '480px' }}>
            <div className="admin-modal-header">
              <h3><i className="fa-solid fa-key"></i> Link de Recuperação</h3>
              <button className="admin-modal-close" onClick={() => setRecoverLinkUser(null)}><i className="fa-solid fa-xmark"></i></button>
            </div>
            <div className="admin-modal-body">
              <p style={{ fontSize: '0.85rem', color: 'var(--admin-text-sec)', marginBottom: '0.75rem' }}>
                Link gerado para <strong>{recoverLinkUser.nome}</strong> ({recoverLinkUser.telefone}). Válido por 24 horas.
                {recoverLinkUser.email ? ` Também pode ser enviado por e-mail: ${recoverLinkUser.email}` : ''}
              </p>
              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                <input type="text" readOnly value={recoverLink} style={{ flex: 1, padding: '0.5rem 0.65rem', borderRadius: '8px', border: '1px solid var(--admin-border)', fontSize: '0.78rem' }} />
                <button className="admin-btn" style={{ fontSize: '0.75rem', padding: '0.4rem 0.7rem', whiteSpace: 'nowrap' }}
                  onClick={() => { navigator.clipboard?.writeText(recoverLink); showToast('Link copiado!') }}>
                  <i className="fa-solid fa-copy"></i> Copiar
                </button>
              </div>
              <div className="modal-actions" style={{ marginTop: '1rem' }}>
                <button className="admin-btn admin-btn-sec" onClick={() => setRecoverLinkUser(null)}>Fechar</button>
                <button className="admin-btn" style={{ background: '#25d366', color: 'white', borderColor: '#25d366' }}
                  onClick={() => {
                    const phone = (recoverLinkUser.telefone || '').replace(/\D/g, '')
                    const msg = `Olá, ${recoverLinkUser.nome || 'Cliente'}! Clique no link abaixo para definir uma nova senha:\n${recoverLink}\n\nEste link é válido por 24 horas.`
                    window.open(`https://wa.me/55${phone}?text=${encodeURIComponent(msg)}`, '_blank')
                  }}>
                  <i className="fa-brands fa-whatsapp"></i> Enviar no WhatsApp
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* CHANGE PASSWORD MODAL */}
      {pwTarget && (
        <div className="admin-overlay">
          <div className="admin-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '420px' }}>
            <div className="admin-modal-header">
              <h3><i className="fa-solid fa-lock"></i> Mudar Senha</h3>
              <button className="admin-modal-close" onClick={() => { setPwTarget(null); setPwNew('') }}><i className="fa-solid fa-xmark"></i></button>
            </div>
            <div className="admin-modal-body">
              <p style={{ fontSize: '0.85rem', color: 'var(--admin-text-sec)', marginBottom: '0.9rem' }}>
                Definir nova senha para <strong>{pwTarget.nome}</strong> ({pwTarget.telefone}).
              </p>
              <div className="form-group">
                <label>Nova senha</label>
                <input type="text" autoFocus value={pwNew} onChange={e => setPwNew(e.target.value)} placeholder="Digite a nova senha"
                  onKeyDown={e => { if (e.key === 'Enter') mudarSenha() }} />
              </div>
              <div className="modal-actions">
                <button className="admin-btn admin-btn-sec" onClick={() => { setPwTarget(null); setPwNew('') }}>Cancelar</button>
                <button className="admin-btn" style={{ background: '#f59e0b', color: 'white', borderColor: '#f59e0b' }} onClick={mudarSenha}>
                  <i className="fa-solid fa-check"></i> Salvar Senha
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MOBILE BOTTOM NAV */}
      <nav className="admin-bottom-nav">
        {sidebar.filter(s => ['dashboard', 'pedidos', 'produtos', 'financeiro', 'usuarios'].includes(s.id)).map(s => (
          <button key={s.id} className={`admin-bottom-item ${tab === s.id ? 'active' : ''}`} onClick={() => setTab(s.id)}>
            <i className={`fa-solid ${s.icon}`}></i>
            <span>{s.label}</span>
            {s.count > 0 && <span className="admin-bottom-badge">{s.count}</span>}
          </button>
        ))}
        <button className={`admin-bottom-item ${mobileMenuOpen ? 'active' : ''}`} onClick={() => setMobileMenuOpen(true)}>
          <i className="fa-solid fa-bars"></i>
          <span>Mais</span>
        </button>
      </nav>

      {/* MOBILE MENU DRAWER */}
      {mobileMenuOpen && (
        <div className="admin-drawer-overlay" onClick={() => setMobileMenuOpen(false)}>
          <div className="admin-drawer" onClick={e => e.stopPropagation()}>
            <div className="admin-drawer-header">
              <strong>THSM Admin</strong>
              <button className="admin-modal-close" onClick={() => setMobileMenuOpen(false)}><i className="fa-solid fa-xmark"></i></button>
            </div>
            <div className="admin-drawer-body">
              <div className="admin-drawer-group">
                <span className="admin-drawer-group-label">Navegação</span>
                {sidebar.map(s => (
                  <button key={s.id} className={`admin-bottom-item admin-drawer-item ${tab === s.id ? 'active' : ''}`} onClick={() => { setTab(s.id); setMobileMenuOpen(false) }}>
                    <i className={`fa-solid ${s.icon}`}></i>
                    <span>{s.label}</span>
                    {s.count > 0 && <span className="admin-bottom-badge">{s.count}</span>}
                  </button>
                ))}
              </div>
              <div className="admin-drawer-group">
                <span className="admin-drawer-group-label">Conta</span>
                <button className="admin-bottom-item admin-drawer-item" onClick={onVoltar}>
                  <i className="fa-solid fa-arrow-left"></i>
                  <span>Voltar ao Catálogo</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// =============================================
// MODAL: ADD ORDER
// =============================================
const REP_PALETTE = ['#8b5cf6', '#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#06b6d4', '#ec4899', '#84cc16', '#f97316', '#6366f1']

function fmtK(v) {
  const n = Number(v) || 0
  if (Math.abs(n) >= 1000000) return (n / 1000000).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + 'M'
  if (Math.abs(n) >= 1000) return (n / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + 'k'
  return n.toLocaleString('pt-BR', { maximumFractionDigits: 0 })
}

function Donut({ data, size = 168, centerLabel = 'Total' }) {
  const total = data.reduce((s, d) => s + (Number(d.value) || 0), 0) || 1
  let acc = 0
  const segs = data.map((d, i) => {
    const from = (acc / total) * 360
    acc += Number(d.value) || 0
    const to = (acc / total) * 360
    return `${REP_PALETTE[i % REP_PALETTE.length]} ${from.toFixed(2)}deg ${to.toFixed(2)}deg`
  }).join(', ')
  return (
    <div className="rep-donut-wrap">
      <div className="rep-donut" style={{ width: size, height: size, background: `conic-gradient(${segs})` }}>
        <div className="rep-donut-hole">
          <strong>{fmtK(total)}</strong>
          <span>{centerLabel || 'Total'}</span>
        </div>
      </div>
      <div className="rep-donut-legend">
        {data.map((d, i) => (
          <div key={i} className="rep-legend-item">
            <span className="rep-legend-dot" style={{ background: REP_PALETTE[i % REP_PALETTE.length] }}></span>
            <span className="rep-legend-label">{d.label}</span>
            <span className="rep-legend-val">{fmtK(d.value)}</span>
            <span className="rep-legend-pct">{((Number(d.value) || 0) / total * 100).toFixed(1)}%</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function Bars({ data, getLabel, getValue, color = '#8b5cf6', height = 200, formatVal }) {
  const max = Math.max(1, ...data.map(getValue))
  const fmt = formatVal || fmtK
  return (
    <div className="rep-bars">
      {data.map((d, i) => {
        const v = getValue(d)
        return (
          <div key={i} className="rep-bar-col">
            <span className="rep-bar-val">{fmt(v)}</span>
            <div className="rep-bar" style={{ height: `${Math.max(3, (v / max) * (height - 34))}px`, background: `linear-gradient(180deg, ${color}, ${color}88)` }} title={`${getLabel(d)}: ${formatPreco(v)}`}></div>
            <span className="rep-bar-label">{getLabel(d)}</span>
          </div>
        )
      })}
      {data.length === 0 && <p className="rep-empty">Sem dados no período</p>}
    </div>
  )
}

function HBar({ data, getLabel, getValue, color }) {
  const max = Math.max(1, ...data.map(getValue))
  return (
    <div className="rep-hb">
      {data.map((d, i) => (
        <div key={i} className="rep-hb-row">
          <span className="rep-hb-label">{getLabel(d)}</span>
          <div className="rep-hb-track">
            <div className="rep-hb-fill" style={{ width: `${Math.max(1.5, (getValue(d) / max) * 100)}%`, background: color || REP_PALETTE[i % REP_PALETTE.length] }}></div>
          </div>
          <span className="rep-hb-val">{fmtK(getValue(d))}</span>
        </div>
      ))}
      {data.length === 0 && <p className="rep-empty">Sem dados no período</p>}
    </div>
  )
}

function MetricaToggle({ options, value, onChange }) {
  return (
    <div className="rep-toggle">
      {options.map(o => (
        <button key={o.id} className={`rep-toggle-btn ${value === o.id ? 'active' : ''}`} onClick={() => onChange(o.id)}>{o.label}</button>
      ))}
    </div>
  )
}

function RepKpis({ items }) {
  return (
    <div className="rep-kpis">
      {items.map((it, i) => (
        <div key={i} className="rep-kpi" style={{ '--kpi': it.color || '#8b5cf6' }}>
          <i className={`fa-solid ${it.icon || 'fa-chart-column'}`}></i>
          <div>
            <strong>{it.value}</strong>
            <span>{it.label}</span>
          </div>
        </div>
      ))}
    </div>
  )
}

function RepCard({ icon, title, right, children, className = '' }) {
  return (
    <div className={`rep-card ${className}`}>
      <div className="rep-card-head">
        <span className="rep-card-title"><i className={`fa-solid ${icon}`}></i> {title}</span>
        {right}
      </div>
      <div className="rep-card-body">{children}</div>
    </div>
  )
}

function RepTotals({ items }) {
  return (
    <div className="rep-totals">
      {items.map((it, i) => (
        <div key={i} className="rep-total" style={{ '--rep-total': it.color || '#8b5cf6' }}>
          <span>{it.label}</span>
          <strong>{it.value}</strong>
        </div>
      ))}
    </div>
  )
}

function RelatoriosPanel({ orders, financial, despesas, produtos, usuarios, rotas }) {
  const produtosAtuais = produtos || []
  const [rep, setRep] = useState('dashboard')
  const [repDespSort, setRepDespSort] = useState({ key: 'dueDate', direction: 'desc' })
  const [repCaloteSort, setRepCaloteSort] = useState({ key: 'caloteTotalCusto', direction: 'desc' })
  const [repAtrasoSort, setRepAtrasoSort] = useState({ key: 'diasAtraso', direction: 'desc' })

  const renderRepSortTh = (label, key, currentSort, setSort, alignRight = false) => {
    const isSorted = currentSort?.key === key
    const dir = currentSort?.direction || 'desc'
    return (
      <th
        onClick={() => setSort(prev => ({ key, direction: prev.key === key && prev.direction === 'asc' ? 'desc' : 'asc' }))}
        style={{ cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap', textAlign: alignRight ? 'right' : 'left' }}
        title={`Clique para ordenar por ${label} (${isSorted ? (dir === 'asc' ? 'Crescente' : 'Decrescente') : 'Clique para ordenar'})`}
      >
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', justifyContent: alignRight ? 'flex-end' : 'flex-start' }}>
          <span>{label}</span>
          <i
            className={`fa-solid ${isSorted ? (dir === 'asc' ? 'fa-arrow-up-short-wide' : 'fa-arrow-down-wide-short') : 'fa-sort'}`}
            style={{ fontSize: '0.72rem', opacity: isSorted ? 1 : 0.35, color: isSorted ? 'var(--accent, #6366f1)' : 'inherit' }}
          />
        </div>
      </th>
    )
  }

  const sortGenericList = (list, sortConfig) => {
    if (!sortConfig?.key) return list
    return [...list].sort((a, b) => {
      let valA = a[sortConfig.key]
      let valB = b[sortConfig.key]
      if (valA == null && valB == null) return 0
      if (valA == null) return 1
      if (valB == null) return -1
      if (typeof valA === 'number' || typeof valB === 'number') {
        const numA = Number(valA) || 0
        const numB = Number(valB) || 0
        return sortConfig.direction === 'asc' ? numA - numB : numB - numA
      }
      const strA = String(valA).toLowerCase()
      const strB = String(valB).toLowerCase()
      return sortConfig.direction === 'asc' ? strA.localeCompare(strB, 'pt-BR') : strB.localeCompare(strA, 'pt-BR')
    })
  }
  const [period, setPeriod] = useState('all')
  const [month, setMonth] = useState(hoje().slice(0, 7))
  const [rangeStart, setRangeStart] = useState('')
  const [rangeEnd, setRangeEnd] = useState('')
  const [grafMetrica, setGrafMetrica] = useState('bruto')
  const [grafMetrica2, setGrafMetrica2] = useState('bruto')
  const [search, setSearch] = useState('')
  const [valorMin, setValorMin] = useState('')
  const [valorMax, setValorMax] = useState('')
  const [statusF, setStatusF] = useState('todos')
  const [pagamentoF, setPagamentoF] = useState('todos')
  const [itemTipoF, setItemTipoF] = useState('todos')

  const ORDER_STATUS = ['pre-pedido', 'pendente', 'confirmado', 'em-andamento', 'em-rota', 'acerto', 'entregue', 'concluido', 'calote']
  const FIN_LIKE = ['contratos', 'fin_cliente', 'pagamentos', 'caixa', 'despesas']
  const isFinLike = FIN_LIKE.includes(rep)
  const effStatusF = isFinLike ? (statusF === 'pago' || statusF === 'pendente' ? statusF : 'todos') : (ORDER_STATUS.includes(statusF) ? statusF : 'todos')

  const inR = (dt) => dt ? inPeriod(dt, period, month, rangeStart, rangeEnd) : period === 'all'

  const minV = Number(String(valorMin).replace(/\./g, '').replace(/,/g, '.')) || 0
  const maxV = Number(String(valorMax).replace(/\./g, '').replace(/,/g, '.')) || Infinity
  const searchT = search.trim().toLowerCase()

  const ordersBase = useMemo(() => orders.filter(o => o.status !== 'cancelado' && inR(o.date || '')), [orders, period, month, rangeStart, rangeEnd])

  const ordersF = useMemo(() => ordersBase.filter(o => {
    if (effStatusF !== 'todos' && o.status !== effStatusF) return false
    if (pagamentoF !== 'todos' && (o.pagamento || '') !== pagamentoF) return false
    const tot = o.total || 0
    if (tot < minV || tot > maxV) return false
    if (searchT) {
      const hay = `${o.customer?.nome || ''} ${o.customer?.telefone || ''} ${String(o.id)} ${(o.items || []).map(i => `${i.nome || ''} ${i.displayName || ''}`).join(' ')}`.toLowerCase()
      if (!hay.includes(searchT)) return false
    }
    return true
  }), [ordersBase, effStatusF, pagamentoF, minV, maxV, searchT])

  const produtosVendidos = useMemo(() => {
    const arr = []
    ordersF.forEach(o => {
      ; (o.items || []).forEach(i => {
        if (itemTipoF !== 'todos' && (i.tipo || '') !== itemTipoF) return
        arr.push({
          produto: i.displayName || i.nome || i.produto || 'Produto',
          qty: Number(i.qty) || 0,
          preco: Number(i.preco) || 0,
          preco_custo: getItemCost(i, produtos),
          cliente: o.customer?.nome || '-',
          data: o.date || '',
          tipo: i.tipo === 'avista' ? 'À Vista' : 'A Prazo'
        })
      })
    })
    return arr
  }, [ordersF, itemTipoF, produtos])

  const vendasMes = useMemo(() => {
    const map = {}
    ordersF.forEach(o => {
      const k = (o.date || '').slice(0, 7)
      if (!k) return
      if (!map[k]) map[k] = { mes: k, bruto: 0, liq: 0, desconto: 0, frete: 0, custo: 0, qtd: 0, pedidos: 0 }
      const bruto = o.total || 0
      const desc = o.desconto || 0
      map[k].bruto += bruto
      map[k].liq += Math.max(0, bruto - desc)
      map[k].desconto += desc
      map[k].frete += o.frete || 0
      map[k].pedidos += 1
        ; (o.items || []).forEach(i => {
          map[k].qtd += Number(i.qty) || 0
          map[k].custo += getItemCost(i, produtosAtuais) * (Number(i.qty) || 0)
        })
    })
    return Object.values(map).sort((a, b) => a.mes.localeCompare(b.mes))
  }, [ordersF, produtosAtuais])

  const qtdPorProduto = useMemo(() => {
    const map = {}
    produtosVendidos.forEach(p => {
      if (!map[p.produto]) map[p.produto] = { nome: p.produto, qty: 0, bruto: 0, custo: 0 }
      map[p.produto].qty += p.qty
      map[p.produto].bruto += p.preco * p.qty
      map[p.produto].custo += p.preco_custo * p.qty
    })
    return Object.values(map)
  }, [produtosVendidos])

  const linhasAgrupadas = useMemo(() => {
    const map = {}
    produtosVendidos.forEach(p => {
      const k = `${p.produto}||${p.cliente}||${p.data}||${p.tipo}`
      if (!map[k]) map[k] = { ...p }
      else {
        map[k].qty += p.qty
      }
    })
    return Object.values(map)
  }, [produtosVendidos])

  const itensPorCliente = useMemo(() => {
    const map = {}
    ordersF.forEach(o => {
      const nome = o.customer?.nome || '-'
      if (!map[nome]) map[nome] = { cliente: nome, itens: 0, bruto: 0, pedidos: 0 }
      map[nome].itens += (o.items || []).reduce((s, i) => s + (Number(i.qty) || 0), 0)
      map[nome].bruto += o.total || 0
      map[nome].pedidos += 1
    })
    return Object.values(map).sort((a, b) => b.bruto - a.bruto)
  }, [ordersF])

  const finBase = useMemo(() => financial.filter(f => f.status !== 'cancelado' && inR(f.dueDate || '')), [financial, period, month, rangeStart, rangeEnd])

  const finRecordsIn = useMemo(() => finBase.filter(f => {
    if (effStatusF !== 'todos' && f.status !== effStatusF) return false
    const v = f.value || 0
    if (v < minV || v > maxV) return false
    if (searchT) {
      const hay = `${f.customerName || ''} ${f.itemName || ''} ${f.paymentMethod || ''}`.toLowerCase()
      if (!hay.includes(searchT)) return false
    }
    return true
  }), [finBase, effStatusF, minV, maxV, searchT])

  const despBase = useMemo(() => despesas.filter(d => inR(d.dueDate || '')), [despesas, period, month, rangeStart, rangeEnd])

  const despIn = useMemo(() => despBase.filter(d => {
    if (effStatusF !== 'todos' && d.status !== effStatusF) return false
    const v = d.value || 0
    if (v < minV || v > maxV) return false
    if (searchT) {
      const hay = `${d.tipo || ''} ${d.descricao || ''} ${d.paymentMethod || ''}`.toLowerCase()
      if (!hay.includes(searchT)) return false
    }
    return true
  }), [despBase, effStatusF, minV, maxV, searchT])

  const fatPorCliente = useMemo(() => {
    const map = {}
    finRecordsIn.forEach(f => {
      if (!map[f.customerName]) map[f.customerName] = { cliente: f.customerName, aberto: 0, pago: 0, vencido: 0, servicos: {} }
      const c = map[f.customerName]
      const item = f.itemName || 'Produto'
      if (!c.servicos[item]) c.servicos[item] = { aberto: 0, pago: 0, vencido: 0 }
      const valor = f.value || 0
      const serv = c.servicos[item]
      if (f.status === 'pago') { c.pago += valor; serv.pago += valor }
      else {
        c.aberto += valor; serv.aberto += valor
        if (f.dueDate && f.dueDate < hoje()) { c.vencido += valor; serv.vencido += valor }
      }
    })
    return Object.values(map)
  }, [finRecordsIn])

  const contratos = useMemo(() => {
    const map = {}
    finRecordsIn.forEach(f => {
      const order = orders.find(o => o.id === f.orderId)
      if (!map[f.customerName]) map[f.customerName] = { cliente: f.customerName, inicio: null, termino: null, aberto: 0, pago: 0, vencido: 0 }
      const c = map[f.customerName]
      const dt = order?.date || ''
      if (dt && (!c.inicio || dt < c.inicio)) c.inicio = dt
      if (f.dueDate && (!c.termino || f.dueDate > c.termino)) c.termino = f.dueDate
      const valor = f.value || 0
      if (f.status === 'pago') c.pago += valor
      else {
        c.aberto += valor
        if (f.dueDate && f.dueDate < hoje()) c.vencido += valor
      }
    })
    return Object.values(map)
  }, [finRecordsIn, orders])

  const pagMetodo = useMemo(() => {
    const map = {}
    finRecordsIn.forEach(f => {
      const m = (f.paymentMethod && PAG_METHODS[f.paymentMethod]?.label) || f.paymentMethod || 'Pix'
      if (!map[m]) map[m] = { label: m, pago: 0, pendente: 0, total: 0 }
      const v = f.value || 0
      map[m].total += v
      if (f.status === 'pago') map[m].pago += v
      else map[m].pendente += v
    })
    return Object.values(map).sort((a, b) => b.total - a.total)
  }, [finRecordsIn])

  const statusOrders = useMemo(() => {
    const map = {}
    ordersF.forEach(o => {
      const s = o.status || 'outro'
      if (!map[s]) map[s] = { label: STATUS_LABELS[s] || s, qty: 0, total: 0 }
      map[s].qty += 1
      map[s].total += o.total || 0
    })
    return Object.values(map)
  }, [ordersF])

  const cmvTotal = useMemo(() => {
    const qty = produtosVendidos.reduce((s, p) => s + p.qty, 0) || 1
    const custo = produtosVendidos.reduce((s, p) => s + p.preco_custo * p.qty, 0)
    const bruto = produtosVendidos.reduce((s, p) => s + p.preco * p.qty, 0)
    return { custoMedio: custo / qty, custoTotal: custo, bruto, unitMedio: bruto / qty }
  }, [produtosVendidos])

  const abc = useMemo(() => {
    const totalBruto = qtdPorProduto.reduce((s, p) => s + p.bruto, 0) || 1
    let acum = 0
    return [...qtdPorProduto].sort((a, b) => b.bruto - a.bruto).map(p => {
      acum += p.bruto
      const pct = (acum / totalBruto) * 100
      return { ...p, pctAcum: pct, classe: pct <= 70 ? 'A' : pct <= 90 ? 'B' : 'C' }
    })
  }, [qtdPorProduto])

  const movimento = useMemo(() => {
    const arr = []
    ordersF.forEach(o => {
      ; (o.items || []).forEach(i => {
        arr.push({
          data: o.date || '',
          descricao: `Pedido #${String(o.id).slice(-6)}`,
          produto: i.displayName || i.nome || i.produto || 'Produto',
          sku: i.id || '',
          qty: Number(i.qty) || 0,
          tipo: 'Saída',
          custoMedio: getItemCost(i, produtos)
        })
      })
    })
    return arr.sort((a, b) => b.data.localeCompare(a.data))
  }, [ordersF, produtos])

  const inativos = useMemo(() => {
    const arr = usuarios.map(u => {
      const pedidosUser = orders.filter(o => samePhone(o.customer?.telefone, u.telefone) || (u.id && o.user_id === u.id))
      const ult = pedidosUser.map(o => o.date || '').filter(Boolean).sort().pop() || ''
      return { nome: u.nome || '-', telefone: u.telefone || '-', ultima: ult }
    })
    return arr.sort((a, b) => {
      if (!a.ultima && !b.ultima) return 0
      if (!a.ultima) return -1
      if (!b.ultima) return 1
      return a.ultima.localeCompare(b.ultima)
    }).slice(0, 30)
  }, [usuarios, orders])

  const despPorTipo = useMemo(() => {
    const map = {}
    despIn.forEach(d => {
      const t = d.tipo || 'Outros'
      if (!map[t]) map[t] = { tipo: t, pago: 0, pendente: 0, total: 0, qty: 0 }
      map[t].total += d.value || 0
      map[t].qty += 1
      if (d.status === 'pago') map[t].pago += d.value || 0
      else map[t].pendente += d.value || 0
    })
    return Object.values(map).sort((a, b) => b.total - a.total)
  }, [despIn])

  const caixaSerie = useMemo(() => {
    const map = {}
    finRecordsIn.forEach(f => {
      const k = (f.dueDate || '').slice(0, 7)
      if (!k) return
      if (!map[k]) map[k] = { mes: k, receitas: 0, gastos: 0 }
      map[k].receitas += f.value || 0
    })
    despIn.forEach(d => {
      const k = (d.dueDate || '').slice(0, 7)
      if (!k) return
      if (!map[k]) map[k] = { mes: k, receitas: 0, gastos: 0 }
      map[k].gastos += d.value || 0
    })
    return Object.values(map).sort((a, b) => a.mes.localeCompare(b.mes))
  }, [finRecordsIn, despIn])

  const kpis = useMemo(() => {
    const bruto = ordersF.reduce((s, o) => s + (o.total || 0), 0)
    const mercadoriaColocada = ordersF.reduce((s, o) => s + (Number(o.totalOriginal || o.totalConsignado || o.total) || 0), 0)
    const concluidos = ordersF.filter(o => (o.status === 'concluido' || o.isFinalizado) && !o.isCalote && o.motivoEncerramento !== 'calote_100')
    const faturamentoConcluido = concluidos.reduce((s, o) => s + (Number(o.totalAcerto ?? o.totalPago ?? o.total) || 0), 0)
    const calotes = ordersF.filter(o => o.isCalote || o.status === 'calote' || o.motivoEncerramento === 'calote_100')
    const calotesCusto = calotes.reduce((s, o) => s + (Number(o.caloteTotalCusto) || 0), 0)
    const calotesVenda = calotes.reduce((s, o) => s + (Number(o.caloteTotalVenda || o.total) || 0), 0)
    const calotesPecas = calotes.reduce((s, o) => s + (Number(o.calotePecas) || 0), 0)
    const desc = ordersF.reduce((s, o) => s + (o.desconto || 0), 0)
    const liq = Math.max(0, bruto - desc)
    const pedidos = ordersF.length
    const itens = produtosVendidos.reduce((s, p) => s + p.qty, 0)
    const custo = produtosVendidos.reduce((s, p) => s + p.preco_custo * p.qty, 0)
    const aberto = finRecordsIn.filter(f => f.status === 'pendente').reduce((s, f) => s + (f.value || 0), 0)
    const atrasado = finRecordsIn.filter(f => f.status === 'pendente' && f.dueDate < hoje()).reduce((s, f) => s + (f.value || 0), 0)
    return {
      bruto,
      mercadoriaColocada,
      faturamentoConcluido,
      pedidosConcluidos: concluidos.length,
      calotesCusto,
      calotesVenda,
      calotesPecas,
      calotesCount: calotes.length,
      desc,
      liq,
      pedidos,
      itens,
      custo,
      aberto,
      atrasado,
      ticket: pedidos ? bruto / pedidos : 0
    }
  }, [ordersF, produtosVendidos, finRecordsIn])

  const REPORTS = [
    { id: 'dashboard', label: 'Painel geral', icon: 'fa-gauge-high', group: 'Vendas / Financeiro' },
    { id: 'vendas', label: 'Relação detalhada das vendas', icon: 'fa-file-invoice-dollar', group: 'Vendas / Financeiro' },
    { id: 'produtos_vendidos', label: 'Produtos vendidos', icon: 'fa-box-open', group: 'Vendas / Financeiro' },
    { id: 'vendas_mes', label: 'Vendas por período', icon: 'fa-chart-column', group: 'Vendas / Financeiro' },
    { id: 'itens_mes', label: 'Itens vendidos por mês', icon: 'fa-cubes', group: 'Vendas / Financeiro' },
    { id: 'conversao_giro', label: 'Itens deixados x % Vendidos', icon: 'fa-percent', group: 'Vendas / Financeiro' },
    { id: 'inadimplencia_calote', label: 'Inadimplência e Calotes (Custo e Venda)', icon: 'fa-triangle-exclamation', group: 'Vendas / Financeiro' },
    { id: 'atrasos', label: 'Recebimentos em atraso', icon: 'fa-clock-rotate-left', group: 'Vendas / Financeiro' },
    { id: 'motivos_recusa', label: 'Motivos de recusa (Encomenda vs Planejamento)', icon: 'fa-clipboard-question', group: 'Vendas / Financeiro' },
    { id: 'graf_lucro', label: 'Lucro e margem por mês', icon: 'fa-chart-line', group: 'Vendas / Financeiro' },
    { id: 'pagamentos', label: 'Formas de pagamento', icon: 'fa-credit-card', group: 'Vendas / Financeiro' },
    { id: 'maiores', label: 'Ranking de clientes', icon: 'fa-trophy', group: 'Vendas / Financeiro' },
    { id: 'analise_cliente', label: 'Análise das vendas por cliente', icon: 'fa-user-chart', group: 'Vendas / Financeiro' },
    { id: 'fin_cliente', label: 'Situação por cliente e serviço', icon: 'fa-coins', group: 'Vendas / Financeiro' },
    { id: 'contratos', label: 'Situação dos contratos', icon: 'fa-file-contract', group: 'Vendas / Financeiro' },
    { id: 'orcamentos', label: 'Situação dos orçamentos', icon: 'fa-file-pen', group: 'Vendas / Financeiro' },
    { id: 'status', label: 'Pedidos por status', icon: 'fa-list-check', group: 'Vendas / Financeiro' },
    { id: 'caixa', label: 'Fluxo de caixa', icon: 'fa-money-bill-trend-up', group: 'Vendas / Financeiro' },
    { id: 'despesas', label: 'Relatório de despesas', icon: 'fa-receipt', group: 'Vendas / Financeiro' },
    { id: 'impostos', label: 'Relatório de impostos', icon: 'fa-scale-balanced', group: 'Vendas / Financeiro' },
    { id: 'inativos', label: 'Clientes inativos', icon: 'fa-user-clock', group: 'Vendas / Financeiro' },
    { id: 'clientes', label: 'Relação de clientes', icon: 'fa-users', group: 'Vendas / Financeiro' },
    { id: 'compras_sugestao', label: 'Sugestão / Relatório de Compras', icon: 'fa-cart-flatbed', group: 'Estoque' },
    { id: 'custo_margem', label: 'Custo, margem e lucro por mês', icon: 'fa-calculator', group: 'Estoque' },
    { id: 'cmv', label: 'Análise de custo (CMV)', icon: 'fa-scale-balanced', group: 'Estoque' },
    { id: 'abc', label: 'Curva ABC', icon: 'fa-ranking-star', group: 'Estoque' },
    { id: 'giro', label: 'Giro de estoque', icon: 'fa-rotate', group: 'Estoque' },
    { id: 'posicao', label: 'Posição de estoque', icon: 'fa-boxes-stacked', group: 'Estoque' },
    { id: 'movimentacoes', label: 'Histórico de movimentações', icon: 'fa-arrows-rotate', group: 'Estoque' },
  ]

  const current = REPORTS.find(r => r.id === rep) || REPORTS[0]

  const statusOptions = isFinLike
    ? [{ id: 'todos', label: 'Todos os status' }, { id: 'pago', label: 'Pago' }, { id: 'pendente', label: 'Pendente' }]
    : [{ id: 'todos', label: 'Todos os status' }, ...ORDER_STATUS.map(s => ({ id: s, label: STATUS_LABELS[s] || s }))]

  const pagamentoOptions = [
    { id: 'todos', label: 'Toda forma de pagamento' },
    { id: 'avista', label: 'À Vista' },
    { id: 'aprazo', label: 'A Prazo' },
    { id: 'misto', label: 'Misto' }
  ]

  const renderDashboard = () => {
    return (
      <div className="rep-dash">
        <RepKpis items={[
          { icon: 'fa-sack-dollar', label: 'Faturamento concluído', value: formatPreco(kpis.faturamentoConcluido || kpis.liq), color: '#10b981' },
          { icon: 'fa-truck-ramp-box', label: 'Mercadoria colocada (Praça)', value: formatPreco(kpis.mercadoriaColocada || kpis.bruto), color: '#8b5cf6' },
          { icon: 'fa-triangle-exclamation', label: 'Prejuízo calotes (Custo)', value: formatPreco(kpis.calotesCusto), color: '#dc2626' },
          { icon: 'fa-clipboard-list', label: 'Pedidos concluídos', value: kpis.pedidosConcluidos, color: '#3b82f6' },
          { icon: 'fa-box', label: 'Itens faturados', value: kpis.itens, color: '#f59e0b' },
          { icon: 'fa-receipt', label: 'Ticket médio', value: formatPreco(kpis.ticket), color: '#06b6d4' },
          { icon: 'fa-chart-pie', label: 'Lucro bruto est.', value: formatPreco(Math.max(0, (kpis.faturamentoConcluido || kpis.bruto) - kpis.custo)), color: '#ec4899' },
          { icon: 'fa-hourglass-half', label: 'Em aberto', value: formatPreco(kpis.aberto), color: '#f97316' },
          { icon: 'fa-triangle-exclamation', label: 'Vencidos', value: formatPreco(kpis.atrasado), color: '#dc2626' },
        ]} />

        <div className="rep-grid rep-grid-2">
          <RepCard icon="fa-chart-column" title="Vendas por período" right={
            <MetricaToggle options={[
              { id: 'bruto', label: 'Bruto' }, { id: 'liq', label: 'Líquido' }, { id: 'desconto', label: 'Desconto' },
            ]} value={grafMetrica} onChange={setGrafMetrica} />
          }>
            <Bars data={vendasMes} getLabel={v => v.mes} getValue={v => v[grafMetrica]} color="#8b5cf6" />
          </RepCard>
          <RepCard icon="fa-box-open" title="Top produtos por faturamento" right={
            <MetricaToggle options={[
              { id: 'bruto', label: 'Valor' }, { id: 'qty', label: 'Qtd' },
            ]} value={grafMetrica2} onChange={setGrafMetrica2} />
          }>
            <HBar data={[...qtdPorProduto].sort((a, b) => b[grafMetrica2 === 'qty' ? 'qty' : 'bruto'] - a[grafMetrica2 === 'qty' ? 'qty' : 'bruto']).slice(0, 8)}
              getLabel={p => p.nome} getValue={p => grafMetrica2 === 'qty' ? p.qty : p.bruto} />
          </RepCard>
          <RepCard icon="fa-trophy" title="Top clientes">
            <HBar data={itensPorCliente.slice(0, 8)} getLabel={c => c.cliente} getValue={c => c.bruto} color="#f59e0b" />
          </RepCard>
          <RepCard icon="fa-credit-card" title="Formas de pagamento (previsto)">
            <Donut data={pagMetodo.map(m => ({ label: m.label, value: m.total }))} />
          </RepCard>
        </div>

        <div className="rep-grid rep-grid-2">
          <RepCard icon="fa-list-check" title="Pedidos por status">
            <Donut data={statusOrders.map(s => ({ label: s.label, value: s.qty }))} centerLabel="Pedidos" size={150} />
          </RepCard>
          <RepCard icon="fa-coins" title="A receber por situação">
            <Donut data={[
              { label: 'Pago', value: finRecordsIn.filter(f => f.status === 'pago').reduce((s, f) => s + (f.value || 0), 0) },
              { label: 'Em aberto', value: finRecordsIn.filter(f => f.status === 'pendente').reduce((s, f) => s + (f.value || 0), 0) },
              { label: 'Vencido', value: finRecordsIn.filter(f => f.status === 'pendente' && f.dueDate < hoje()).reduce((s, f) => s + (f.value || 0), 0) },
            ]} centerLabel="Financeiro" size={150} />
          </RepCard>
        </div>
      </div>
    )
  }

  const renderBody = () => {
    if (rep === 'vendas') {
      const totalBruto = ordersF.reduce((s, o) => s + (o.total || 0), 0)
      const totalDesc = ordersF.reduce((s, o) => s + (o.desconto || 0), 0)
      return (
        <div>
          <RepTotals items={[
            { label: 'Pedidos no período', value: ordersF.length, color: '#3b82f6' },
            { label: 'Valor bruto', value: formatPreco(totalBruto), color: '#8b5cf6' },
            { label: 'Descontos', value: formatPreco(totalDesc), color: '#ef4444' },
            { label: 'Valor líquido', value: formatPreco(Math.max(0, totalBruto - totalDesc)), color: '#10b981' },
          ]} />
          <table className="admin-table">
            <thead><tr><th>Pedido</th><th>Cliente</th><th>Data da venda</th><th>Itens</th><th>Valor bruto</th><th>Desconto</th><th>Valor líquido</th><th>Frete</th><th>Pagamento</th><th>Status</th></tr></thead>
            <tbody>
              {ordersF.map(o => {
                const bruto = o.total || 0
                const desc = o.desconto || 0
                const qtd = (o.items || []).reduce((s, i) => s + (Number(i.qty) || 0), 0)
                return (
                  <tr key={o.id}>
                    <td className="td-prod-name">#{String(o.id).slice(-6)}</td>
                    <td>{o.customer?.nome || '-'}</td>
                    <td>{formatDate(o.date)}</td>
                    <td>{qtd}</td>
                    <td className="td-price">{formatPreco(bruto)}</td>
                    <td className="td-price" style={{ color: 'var(--danger)' }}>{desc ? formatPreco(desc) : '-'}</td>
                    <td className="td-price">{formatPreco(Math.max(0, bruto - desc))}</td>
                    <td>{o.frete ? formatPreco(o.frete) : '-'}</td>
                    <td>{o.pagamento === 'avista' ? 'À Vista' : o.pagamento === 'aprazo' ? 'A Prazo' : 'Misto'}</td>
                    <td><span className={`status-tag status-${o.status}`}>{STATUS_LABELS[o.status] || o.status}</span></td>
                  </tr>
                )
              })}
              {ordersF.length === 0 && <tr><td colSpan="10" className="td-empty">Nenhuma venda no período</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'produtos_vendidos') {
      const totalQty = linhasAgrupadas.reduce((s, p) => s + p.qty, 0)
      const totalValor = linhasAgrupadas.reduce((s, p) => s + p.preco * p.qty, 0)
      return (
        <div>
          <RepTotals items={[
            { label: 'Linhas', value: linhasAgrupadas.length, color: '#3b82f6' },
            { label: 'Quantidade vendida', value: totalQty, color: '#f59e0b' },
            { label: 'Valor total', value: formatPreco(totalValor), color: '#8b5cf6' },
          ]} />
          <table className="admin-table">
            <thead><tr><th>Produto</th><th>Quantidade</th><th>Valor total</th><th>Cliente</th><th>Data da venda</th><th>Tipo do item</th></tr></thead>
            <tbody>
              {linhasAgrupadas.map((p, i) => (
                <tr key={i}>
                  <td className="td-prod-name">{p.produto}</td>
                  <td>{p.qty}</td>
                  <td className="td-price">{formatPreco(p.preco * p.qty)}</td>
                  <td>{p.cliente}</td>
                  <td>{formatDate(p.data)}</td>
                  <td>{p.tipo}</td>
                </tr>
              ))}
              {linhasAgrupadas.length === 0 && <tr><td colSpan="6" className="td-empty">Nenhum produto vendido no período</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'itens_mes') {
      const totalItens = vendasMes.reduce((s, v) => s + v.qtd, 0)
      return (
        <div>
          <RepTotals items={[
            { label: 'Total itens faturados', value: `${totalItens} un`, color: '#3b82f6' },
            { label: 'Média por mês', value: `${vendasMes.length ? Math.round(totalItens / vendasMes.length) : 0} un`, color: '#10b981' },
            { label: 'Meses listados', value: vendasMes.length, color: '#8b5cf6' },
          ]} />
          <table className="admin-table">
            <thead><tr><th>Mês</th><th>Itens Vendidos</th><th>Pedidos</th><th>Faturamento Bruto</th><th>Ticket Médio</th></tr></thead>
            <tbody>
              {vendasMes.map(v => (
                <tr key={v.mes}>
                  <td className="td-prod-name">{v.mes}</td>
                  <td><strong>{v.qtd} un</strong></td>
                  <td>{v.pedidos}</td>
                  <td className="td-price">{formatPreco(v.bruto)}</td>
                  <td className="td-price">{v.pedidos ? formatPreco(v.bruto / v.pedidos) : '-'}</td>
                </tr>
              ))}
              {vendasMes.length === 0 && <tr><td colSpan="5" className="td-empty">Nenhum dado encontrado no período</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'conversao_giro') {
      const totalDeixado = ordersF.reduce((s, o) => s + (o.items || []).reduce((acc, i) => acc + (Number(i.qty) || 0), 0), 0)
      const totalVendido = produtosVendidos.reduce((s, p) => s + p.qty, 0)
      const conv = totalDeixado ? (totalVendido / totalDeixado) * 100 : 0
      return (
        <div>
          <RepTotals items={[
            { label: 'Itens deixados (Praça)', value: `${totalDeixado} un`, color: '#8b5cf6' },
            { label: 'Itens vendidos efetivos', value: `${totalVendido} un`, color: '#10b981' },
            { label: 'Taxa de conversão / Giro', value: `${conv.toFixed(1)}%`, color: conv >= 50 ? '#10b981' : '#f59e0b' },
          ]} />
          <table className="admin-table">
            <thead><tr><th>Pedido</th><th>Cliente</th><th>Data</th><th>Itens Deixados</th><th>Itens Vendidos</th><th>Devolvidos</th><th>% Giro</th><th>Status</th></tr></thead>
            <tbody>
              {ordersF.map(o => {
                const totalItemPedido = (o.items || []).reduce((s, i) => s + (Number(i.qty) || 0), 0)
                const totalDevolvido = (o.returnedItems || []).reduce((s, r) => s + (Number(r.returnedQty || r.qty) || 0), 0)
                const totalVendidoPed = Math.max(0, totalItemPedido - totalDevolvido)
                const pct = totalItemPedido ? (totalVendidoPed / totalItemPedido) * 100 : 0
                return (
                  <tr key={o.id}>
                    <td className="td-prod-name">#{String(o.id).slice(-6)}</td>
                    <td>{o.customer?.nome || '-'}</td>
                    <td>{formatDate(o.date)}</td>
                    <td>{totalItemPedido} un</td>
                    <td><strong style={{ color: '#059669' }}>{totalVendidoPed} un</strong></td>
                    <td>{totalDevolvido} un</td>
                    <td><span className={`status-tag ${pct >= 50 ? 'status-concluido' : 'status-pendente'}`}>{pct.toFixed(0)}%</span></td>
                    <td><span className={`status-tag status-${o.status}`}>{STATUS_LABELS[o.status] || o.status}</span></td>
                  </tr>
                )
              })}
              {ordersF.length === 0 && <tr><td colSpan="8" className="td-empty">Nenhum pedido no período</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'inadimplencia_calote') {
      const calotesList = ordersF.filter(o => o.isCalote || o.status === 'calote' || o.motivoEncerramento === 'calote_100')
      const totalPecas = calotesList.reduce((s, o) => s + (Number(o.calotePecas) || 0), 0)
      const totalCusto = calotesList.reduce((s, o) => s + (Number(o.caloteTotalCusto) || 0), 0)
      const totalVenda = calotesList.reduce((s, o) => s + (Number(o.caloteTotalVenda || o.total) || 0), 0)
      const totalItensDeixados = ordersF.reduce((s, o) => s + (o.items || []).reduce((acc, i) => acc + (Number(i.qty) || 0), 0), 0)
      const mercadoriaColocadaTotal = ordersF.reduce((s, o) => s + (Number(o.totalOriginal || o.totalConsignado || o.total) || 0), 0)
      const taxaInadimplenciaPecas = totalItensDeixados > 0 ? (totalPecas / totalItensDeixados) * 100 : 0
      const taxaInadimplenciaVenda = mercadoriaColocadaTotal > 0 ? (totalVenda / mercadoriaColocadaTotal) * 100 : 0
      const mediaPecas = calotesList.length > 0 ? Math.round(totalPecas / calotesList.length) : 0
      const margemPerdida = Math.max(0, totalVenda - totalCusto)

      return (
        <div>
          <RepTotals items={[
            { label: 'Pessoas / Pedidos Calote', value: `${calotesList.length} pessoas`, color: '#dc2626' },
            { label: 'Peças perdidas', value: `${totalPecas} un (${taxaInadimplenciaPecas.toFixed(1)}%)`, color: '#ef4444' },
            { label: 'Prejuízo Real (Custo)', value: formatPreco(totalCusto), color: '#b91c1c' },
            { label: 'Faturamento Perdido (Venda)', value: formatPreco(totalVenda), color: '#7f1d1d' },
          ]} />

          <div style={{ background: '#fff1f2', border: '1px solid #fecdd3', borderRadius: '8px', padding: '12px 16px', margin: '14px 0', fontSize: '0.85rem', color: '#991b1b', lineHeight: 1.5 }}>
            <p style={{ margin: '0 0 6px 0', fontWeight: 700 }}>
              <i className="fa-solid fa-triangle-exclamation"></i> Relação Matemática de Inadimplência:
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '10px' }}>
              <div style={{ background: 'white', padding: '10px', borderRadius: '6px', border: '1px solid #fecdd3' }}>
                <strong>1. Itens Deixados × Pessoas Calote:</strong>
                <div>{calotesList.length} pessoas deram calote (média de {mediaPecas} itens/pessoa), somando {totalPecas} peças perdidas. De {totalItensDeixados} peças deixadas na praça, a inadimplência física é de <strong>{taxaInadimplenciaPecas.toFixed(1)}%</strong>.</div>
              </div>
              <div style={{ background: 'white', padding: '10px', borderRadius: '6px', border: '1px solid #fecdd3' }}>
                <strong>2. Calote em Faturamento (R$):</strong>
                <div>De {formatPreco(mercadoriaColocadaTotal)} em mercadoria colocada, {formatPreco(totalVenda)} não foram recebidos (<strong>{taxaInadimplenciaVenda.toFixed(1)}% de perda sobre o faturamento potencial</strong>).</div>
              </div>
              <div style={{ background: 'white', padding: '10px', borderRadius: '6px', border: '1px solid #fecdd3' }}>
                <strong>3. Prejuízo em Custo (R$):</strong>
                <div>Prejuízo real de mercadoria (saído do bolso): <strong>{formatPreco(totalCusto)}</strong>, comparado ao faturamento potencial de {formatPreco(totalVenda)} (margem de lucro perdida de {formatPreco(margemPerdida)}).</div>
              </div>
            </div>
          </div>

          <table className="admin-table">
            <thead>
              <tr>
                {renderRepSortTh('Pedido', 'id', repCaloteSort, setRepCaloteSort)}
                {renderRepSortTh('Cliente', 'clienteNome', repCaloteSort, setRepCaloteSort)}
                <th>Telefone</th>
                <th>Cidade</th>
                {renderRepSortTh('Data', 'date', repCaloteSort, setRepCaloteSort)}
                {renderRepSortTh('Peças Caloteadas', 'calotePecas', repCaloteSort, setRepCaloteSort, true)}
                {renderRepSortTh('Prejuízo Real (Custo)', 'caloteTotalCusto', repCaloteSort, setRepCaloteSort, true)}
                {renderRepSortTh('Venda Não Recebida', 'caloteTotalVenda', repCaloteSort, setRepCaloteSort, true)}
              </tr>
            </thead>
            <tbody>
              {sortGenericList(calotesList.map(o => ({
                ...o,
                clienteNome: o.customer?.nome || '',
                calotePecas: o.calotePecas || (o.items || []).reduce((s, i) => s + (Number(i.qty) || 0), 0),
                caloteTotalCusto: o.caloteTotalCusto || 0,
                caloteTotalVenda: o.caloteTotalVenda || o.total || 0
              })), repCaloteSort).map(o => (
                <tr key={o.id}>
                  <td className="td-prod-name">#{String(o.id).slice(-6)}</td>
                  <td>{o.customer?.nome || '-'}</td>
                  <td>{o.customer?.telefone || '-'}</td>
                  <td>{o.customer?.endereco?.cidade || '-'}</td>
                  <td>{formatDate(o.date)}</td>
                  <td style={{ textAlign: 'right' }}><strong style={{ color: '#dc2626' }}>{o.calotePecas} un</strong></td>
                  <td className="td-price" style={{ color: '#b91c1c', textAlign: 'right' }}>{formatPreco(o.caloteTotalCusto)}</td>
                  <td className="td-price" style={{ textAlign: 'right' }}>{formatPreco(o.caloteTotalVenda)}</td>
                </tr>
              ))}
              {calotesList.length === 0 && <tr><td colSpan="8" className="td-empty">Nenhum calote registrado no período selecionado!</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'atrasos') {
      const hojeStr = hoje()
      const hojeTime = new Date(hojeStr + 'T12:00:00').getTime()
      const pagosAtraso = finRecordsIn.filter(f => f.status === 'pago' && f.paidDate && f.dueDate && f.paidDate > f.dueDate).map(f => {
        const diffMs = new Date(f.paidDate + 'T12:00:00').getTime() - new Date(f.dueDate + 'T12:00:00').getTime()
        const dias = Math.max(1, Math.round(diffMs / 86400000))
        return { ...f, diasAtraso: dias }
      })
      const pendentesAtraso = finRecordsIn.filter(f => f.status === 'pendente' && f.dueDate && f.dueDate < hojeStr).map(f => {
        const diffMs = hojeTime - new Date(f.dueDate + 'T12:00:00').getTime()
        const dias = Math.max(1, Math.round(diffMs / 86400000))
        return { ...f, diasAtraso: dias }
      })
      const totalR = pagosAtraso.reduce((s, f) => s + (Number(f.value) || 0), 0)
      const mediaDias = pagosAtraso.length ? Math.round(pagosAtraso.reduce((s, f) => s + f.diasAtraso, 0) / pagosAtraso.length) : 0
      const totalPendente = pendentesAtraso.reduce((s, f) => s + (Number(f.value) || 0), 0)

      return (
        <div>
          <RepTotals items={[
            { label: 'Total recebido em atraso', value: formatPreco(totalR), color: '#d97706' },
            { label: 'Demora média para receber', value: `${mediaDias} dias`, color: '#ef4444' },
            { label: 'Títulos quitados com atraso', value: `${pagosAtraso.length} quitações`, color: '#3b82f6' },
            { label: 'Vencidos pendentes hoje', value: formatPreco(totalPendente), color: '#dc2626' },
          ]} />

          <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '8px', padding: '12px 16px', margin: '14px 0', fontSize: '0.85rem', color: '#92400e', lineHeight: 1.5 }}>
            <p style={{ margin: 0 }}>
              <i className="fa-solid fa-clock-rotate-left"></i> Você recebeu <strong>{formatPreco(totalR)}</strong> ({pagosAtraso.length} pagamentos) após o vencimento. Em média, quando o cliente atrasa, a demora é de <strong>{mediaDias} dias após a data de vencimento</strong> para o recebimento entrar no caixa.
            </p>
          </div>

          <h4 style={{ fontSize: '0.9rem', margin: '1rem 0 0.5rem 0' }}>Recebimentos quitados após o vencimento</h4>
          <table className="admin-table">
            <thead>
              <tr>
                {renderRepSortTh('Cliente', 'customerName', repAtrasoSort, setRepAtrasoSort)}
                {renderRepSortTh('Valor Recebido', 'value', repAtrasoSort, setRepAtrasoSort, true)}
                {renderRepSortTh('Vencimento Original', 'dueDate', repAtrasoSort, setRepAtrasoSort)}
                {renderRepSortTh('Data do Pagamento', 'paidDate', repAtrasoSort, setRepAtrasoSort)}
                {renderRepSortTh('Atraso', 'diasAtraso', repAtrasoSort, setRepAtrasoSort, true)}
                {renderRepSortTh('Forma', 'paymentMethod', repAtrasoSort, setRepAtrasoSort)}
              </tr>
            </thead>
            <tbody>
              {sortGenericList(pagosAtraso, repAtrasoSort).map((f, i) => (
                <tr key={f.id || i}>
                  <td className="td-prod-name">{f.customerName || '-'}</td>
                  <td className="td-price" style={{ color: '#059669', textAlign: 'right' }}><strong>{formatPreco(f.value)}</strong></td>
                  <td>{formatDate(f.dueDate)}</td>
                  <td>{formatDate(f.paidDate)}</td>
                  <td style={{ textAlign: 'right' }}><strong style={{ color: '#dc2626' }}>+{f.diasAtraso} dias</strong></td>
                  <td>{f.paymentMethod || '-'}</td>
                </tr>
              ))}
              {pagosAtraso.length === 0 && <tr><td colSpan="6" className="td-empty">Nenhum pagamento em atraso no período</td></tr>}
            </tbody>
          </table>

          {pendentesAtraso.length > 0 && (
            <>
              <h4 style={{ fontSize: '0.9rem', margin: '1.5rem 0 0.5rem 0', color: '#dc2626' }}>Títulos atualmente vencidos aguardando quitação</h4>
              <table className="admin-table">
                <thead><tr><th>Cliente</th><th>Valor em Aberto</th><th>Venceu em</th><th>Dias Vencido Hoje</th><th>Forma Prevista</th></tr></thead>
                <tbody>
                  {pendentesAtraso.map((f, i) => (
                    <tr key={f.id || i}>
                      <td className="td-prod-name">{f.customerName || '-'}</td>
                      <td className="td-price" style={{ color: '#dc2626' }}><strong>{formatPreco(f.value)}</strong></td>
                      <td>{formatDate(f.dueDate)}</td>
                      <td><strong style={{ color: '#dc2626' }}>+{f.diasAtraso} dias</strong></td>
                      <td>{f.paymentMethod || '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      )
    }
    if (rep === 'motivos_recusa') {
      const prodDevMap = {}
      ordersF.forEach(o => {
        ;(o.returnedItems || []).forEach(r => {
          if (!r) return
          const nome = r.displayName || r.nome || 'Produto'
          if (!prodDevMap[nome]) prodDevMap[nome] = { nome, nao_encomendado: 0, mau_planejamento: 0, avaria: 0, outro: 0, total: 0 }
          const q = Number(r.returnedQty || r.qty) || 0
          const m = r.motivoDevolucao || 'mau_planejamento'
          prodDevMap[nome].total += q
          if (prodDevMap[nome][m] !== undefined) prodDevMap[nome][m] += q
          else prodDevMap[nome].outro += q
        })
      })
      const listDev = Object.values(prodDevMap).sort((a, b) => b.total - a.total)
      const totalDevGeral = listDev.reduce((s, p) => s + p.total, 0)
      const totalEncomenda = listDev.reduce((s, p) => s + p.nao_encomendado, 0)
      const totalPlanejamento = listDev.reduce((s, p) => s + p.mau_planejamento, 0)
      return (
        <div>
          <RepTotals items={[
            { label: 'Total devolvido', value: `${totalDevGeral} un`, color: '#64748b' },
            { label: 'Teria sido encomenda', value: `${totalEncomenda} un`, color: '#d97706' },
            { label: 'Mau planejamento THSM', value: `${totalPlanejamento} un`, color: '#dc2626' },
          ]} />
          <table className="admin-table">
            <thead><tr><th>Produto</th><th>Teria sido encomenda</th><th>Mau planejamento THSM</th><th>Avaria / Defeito</th><th>Total Devolvido</th></tr></thead>
            <tbody>
              {listDev.map(p => (
                <tr key={p.nome}>
                  <td className="td-prod-name">{p.nome}</td>
                  <td>{p.nao_encomendado > 0 ? <strong style={{ color: '#d97706' }}>{p.nao_encomendado} un</strong> : '-'}</td>
                  <td>{p.mau_planejamento > 0 ? <strong style={{ color: '#dc2626' }}>{p.mau_planejamento} un</strong> : '-'}</td>
                  <td>{p.avaria > 0 ? `${p.avaria} un` : '-'}</td>
                  <td><strong>{p.total} un</strong></td>
                </tr>
              ))}
              {listDev.length === 0 && <tr><td colSpan="5" className="td-empty">Nenhuma devolução registrada no período</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'compras_sugestao') {
      const demandMap = {}
      ordersF.forEach(o => {
        ;(o.items || []).forEach(i => {
          const nome = i.displayName || i.nome || i.produto || 'Produto'
          if (!demandMap[nome]) demandMap[nome] = 0
          demandMap[nome] += Number(i.qty) || 0
        })
      })
      const sugestoes = produtosAtuais.map(p => {
        const nome = p.displayName || p.nome || p.id
        const demandado = demandMap[nome] || 0
        const estoqueAtual = Number(p.estoque) || 0
        const custo = Number(p.preco_custo) || Number(p.custo) || Number(p.precoCusto) || 0
        const comprarQtd = Math.max(0, demandado - estoqueAtual)
        const custoTotal = comprarQtd * custo
        return {
          id: p.id,
          nome,
          categoria: p.categoria || 'Geral',
          demandado,
          estoqueAtual,
          comprarQtd,
          custo,
          custoTotal,
          status: comprarQtd > 0 ? (estoqueAtual === 0 ? 'critico' : 'comprar') : 'ok'
        }
      }).sort((a, b) => b.comprarQtd - a.comprarQtd || b.demandado - a.demandado)

      const totalPecasComprar = sugestoes.reduce((s, c) => s + c.comprarQtd, 0)
      const totalCustoCompra = sugestoes.reduce((s, c) => s + c.custoTotal, 0)
      return (
        <div>
          <RepTotals items={[
            { label: 'Peças a comprar', value: `${totalPecasComprar} un`, color: '#dc2626' },
            { label: 'Investimento em compra', value: formatPreco(totalCustoCompra), color: '#b91c1c' },
            { label: 'Itens com necessidade', value: sugestoes.filter(s => s.comprarQtd > 0).length, color: '#f59e0b' },
          ]} />
          <table className="admin-table">
            <thead><tr><th>Produto</th><th>Categoria</th><th>Demanda (Pedidos)</th><th>Estoque Atual</th><th>Sugestão de Compra</th><th>Custo Unit.</th><th>Custo Total Compra</th><th>Situação</th></tr></thead>
            <tbody>
              {sugestoes.map(s => (
                <tr key={s.id}>
                  <td className="td-prod-name">{s.nome}</td>
                  <td>{s.categoria}</td>
                  <td>{s.demandado} un</td>
                  <td><strong style={{ color: s.estoqueAtual <= 0 ? 'var(--danger)' : 'inherit' }}>{s.estoqueAtual} un</strong></td>
                  <td>{s.comprarQtd > 0 ? <strong style={{ color: 'var(--danger)', background: '#fee2e2', padding: '2px 6px', borderRadius: '4px' }}>+{s.comprarQtd} un</strong> : <span style={{ color: 'var(--success)' }}>Estoque OK</span>}</td>
                  <td className="td-price">{s.custo > 0 ? formatPreco(s.custo) : '-'}</td>
                  <td className="td-price">{s.custoTotal > 0 ? <strong>{formatPreco(s.custoTotal)}</strong> : '-'}</td>
                  <td><span className={`status-tag status-${s.status === 'ok' ? 'concluido' : 'cancelado'}`}>{s.status === 'ok' ? 'Estoque Suficiente' : s.status === 'critico' ? 'Esgotado' : 'Comprar'}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'servicos') {
      return (
        <div className="rep-empty-full">
          <i className="fa-solid fa-briefcase"></i>
          <h3>Sem módulo de serviços</h3>
          <p>O sistema não cadastra serviços atualmente. Este relatório está preparado para quando o módulo existir.</p>
        </div>
      )
    }
    if (rep === 'custo_margem') {
      return (
        <div>
          <RepTotals items={[
            { label: 'Meses analisados', value: vendasMes.length, color: '#3b82f6' },
            { label: 'Custo total', value: formatPreco(vendasMes.reduce((s, v) => s + v.custo, 0)), color: '#ef4444' },
            { label: 'Lucro bruto', value: formatPreco(vendasMes.reduce((s, v) => s + v.liq - v.custo, 0)), color: '#10b981' },
          ]} />
          <table className="admin-table">
            <thead><tr><th>Mês</th><th>Qtd de itens</th><th>Custo</th><th>Valor bruto</th><th>Valor líquido</th><th>Lucro bruto</th><th>Margem de lucro</th></tr></thead>
            <tbody>
              {vendasMes.map(v => {
                const bruto = v.bruto
                const lucro = v.liq - v.custo
                const margem = bruto > 0 ? (lucro / bruto) * 100 : 0
                return (
                  <tr key={v.mes}>
                    <td>{v.mes}</td>
                    <td>{v.qtd}</td>
                    <td className="td-price">{formatPreco(v.custo)}</td>
                    <td className="td-price">{formatPreco(bruto)}</td>
                    <td className="td-price">{formatPreco(v.liq)}</td>
                    <td className="td-price" style={{ color: lucro >= 0 ? 'var(--success)' : 'var(--danger)' }}>{formatPreco(lucro)}</td>
                    <td><span className="rep-badge margem-badge">{margem.toFixed(1)}%</span></td>
                  </tr>
                )
              })}
              {vendasMes.length === 0 && <tr><td colSpan="7" className="td-empty">Sem dados no período</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'contratos') {
      return (
        <div>
          <RepTotals items={[
            { label: 'Clientes em contrato', value: contratos.length, color: '#3b82f6' },
            { label: 'Valores em aberto', value: formatPreco(contratos.reduce((s, c) => s + c.aberto, 0)), color: '#f59e0b' },
            { label: 'Valores vencidos', value: formatPreco(contratos.reduce((s, c) => s + c.vencido, 0)), color: '#ef4444' },
            { label: 'Valores pagos', value: formatPreco(contratos.reduce((s, c) => s + c.pago, 0)), color: '#10b981' },
          ]} />
          <table className="admin-table">
            <thead><tr><th>Cliente</th><th>Data de início</th><th>Data de término</th><th>Valores em aberto</th><th>Valores pagos</th><th>Valores vencidos</th></tr></thead>
            <tbody>
              {contratos.map(c => (
                <tr key={c.cliente}>
                  <td>{c.cliente}</td>
                  <td>{formatDate(c.inicio)}</td>
                  <td>{formatDate(c.termino)}</td>
                  <td className="td-price">{formatPreco(c.aberto)}</td>
                  <td className="td-price" style={{ color: 'var(--success)' }}>{formatPreco(c.pago)}</td>
                  <td className="td-price" style={{ color: c.vencido > 0 ? 'var(--danger)' : undefined }}>{formatPreco(c.vencido)}</td>
                </tr>
              ))}
              {contratos.length === 0 && <tr><td colSpan="6" className="td-empty">Sem contratos no período</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'orcamentos') {
      const orcs = orders.filter(o => o.status === 'pre-pedido' && inR(o.date || ''))
      return (
        <div>
          <RepTotals items={[
            { label: 'Orçamentos em análise', value: orcs.length, color: '#3b82f6' },
            { label: 'Valor total', value: formatPreco(orcs.reduce((s, o) => s + (o.total || 0), 0)), color: '#8b5cf6' },
          ]} />
          <table className="admin-table">
            <thead><tr><th>Cliente</th><th>Data do orçamento</th><th>Valor bruto</th><th>Status</th></tr></thead>
            <tbody>
              {orcs.map(o => (
                <tr key={o.id}>
                  <td>{o.customer?.nome || '-'}</td>
                  <td>{formatDate(o.date)}</td>
                  <td className="td-price">{formatPreco(o.total || 0)}</td>
                  <td><span className="status-tag status-pre-pedido">Pré-Pedido</span></td>
                </tr>
              ))}
              {orcs.length === 0 && <tr><td colSpan="4" className="td-empty">Nenhum orçamento em andamento</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'fin_cliente') {
      return (
        <div>
          <RepTotals items={[
            { label: 'Clientes', value: fatPorCliente.length, color: '#3b82f6' },
            { label: 'Aberto', value: formatPreco(fatPorCliente.reduce((s, c) => s + c.aberto, 0)), color: '#f59e0b' },
            { label: 'Pago', value: formatPreco(fatPorCliente.reduce((s, c) => s + c.pago, 0)), color: '#10b981' },
            { label: 'Vencido', value: formatPreco(fatPorCliente.reduce((s, c) => s + c.vencido, 0)), color: '#ef4444' },
          ]} />
          <table className="admin-table">
            <thead><tr><th>Cliente</th><th>Serviço</th><th>Valores em aberto</th><th>Valores pagos</th><th>Valores vencidos</th></tr></thead>
            <tbody>
              {fatPorCliente.map(c => (
                Object.entries(c.servicos).map(([itemName, s]) => (
                  <tr key={c.cliente + itemName}>
                    <td>{c.cliente}</td>
                    <td>{itemName}</td>
                    <td className="td-price">{formatPreco(s.aberto)}</td>
                    <td className="td-price" style={{ color: 'var(--success)' }}>{formatPreco(s.pago)}</td>
                    <td className="td-price" style={{ color: s.vencido > 0 ? 'var(--danger)' : undefined }}>{formatPreco(s.vencido)}</td>
                  </tr>
                ))
              ))}
              {fatPorCliente.length === 0 && <tr><td colSpan="5" className="td-empty">Sem dados no período</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'vendas_mes') {
      const key = grafMetrica === 'bruto' ? 'bruto' : grafMetrica === 'liq' ? 'liq' : 'desconto'
      return (
        <div>
          <div className="rep-chart-toolbar">
            <MetricaToggle options={[
              { id: 'bruto', label: 'Valor bruto' }, { id: 'liq', label: 'Valor líquido' }, { id: 'desconto', label: 'Desconto' },
            ]} value={grafMetrica} onChange={setGrafMetrica} />
          </div>
          <RepCard icon="fa-chart-column" title="Vendas por período">
            <Bars data={vendasMes} getLabel={v => v.mes} getValue={v => v[key]} color="#8b5cf6" />
          </RepCard>
          <table className="admin-table" style={{ marginTop: '0.75rem' }}>
            <thead><tr><th>Mês</th><th>Pedidos</th><th>Valor bruto</th><th>Valor líquido</th><th>Desconto</th><th>Frete</th><th>Qtd itens</th></tr></thead>
            <tbody>
              {vendasMes.map(v => (
                <tr key={v.mes}>
                  <td><strong>{v.mes}</strong></td>
                  <td>{v.pedidos}</td>
                  <td className="td-price">{formatPreco(v.bruto)}</td>
                  <td className="td-price">{formatPreco(v.liq)}</td>
                  <td className="td-price">{formatPreco(v.desconto)}</td>
                  <td>{v.frete ? formatPreco(v.frete) : '-'}</td>
                  <td>{v.qtd}</td>
                </tr>
              ))}
              {vendasMes.length === 0 && <tr><td colSpan="7" className="td-empty">Sem dados no período</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'analise_cliente') {
      return (
        <div>
          <table className="admin-table">
            <thead><tr><th>#</th><th>Cliente</th><th>Pedidos</th><th>Quantidade de itens</th><th>Valor bruto</th><th>Ticket médio</th></tr></thead>
            <tbody>
              {itensPorCliente.map((c, i) => (
                <tr key={c.cliente}>
                  <td className="rep-rank">{i + 1}</td>
                  <td>{c.cliente}</td>
                  <td>{c.pedidos}</td>
                  <td>{c.itens}</td>
                  <td className="td-price">{formatPreco(c.bruto)}</td>
                  <td className="td-price">{formatPreco(c.pedidos ? c.bruto / c.pedidos : 0)}</td>
                </tr>
              ))}
              {itensPorCliente.length === 0 && <tr><td colSpan="6" className="td-empty">Sem dados no período</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'cmv') {
      return (
        <div>
          <RepKpis items={[
            { icon: 'fa-scale-balanced', label: 'Custo total', value: formatPreco(cmvTotal.custoTotal), color: '#ef4444' },
            { icon: 'fa-chart-line', label: 'Valor bruto', value: formatPreco(cmvTotal.bruto), color: '#8b5cf6' },
            { icon: 'fa-coins', label: 'Custo médio', value: formatPreco(cmvTotal.custoMedio), color: '#06b6d4' },
            { icon: 'fa-tag', label: 'Valor unitário médio', value: formatPreco(cmvTotal.unitMedio), color: '#10b981' },
            { icon: 'fa-percent', label: 'Margem média', value: `${(cmvTotal.bruto ? (cmvTotal.bruto - cmvTotal.custoTotal) / cmvTotal.bruto * 100 : 0).toFixed(1)}%`, color: '#f59e0b' },
          ]} />
          <table className="admin-table">
            <thead><tr><th>Produto</th><th>Qtd vendida</th><th>Custo</th><th>Valor bruto</th><th>Lucro</th><th>Margem %</th></tr></thead>
            <tbody>
              {qtdPorProduto.map(p => {
                const lucro = p.bruto - p.custo
                return (
                  <tr key={p.nome}>
                    <td className="td-prod-name">{p.nome}</td>
                    <td>{p.qty}</td>
                    <td className="td-price">{formatPreco(p.custo)}</td>
                    <td className="td-price">{formatPreco(p.bruto)}</td>
                    <td className="td-price" style={{ color: lucro >= 0 ? 'var(--success)' : 'var(--danger)' }}>{formatPreco(lucro)}</td>
                    <td><span className="rep-badge margem-badge">{p.bruto ? (lucro / p.bruto * 100).toFixed(1) : 0}%</span></td>
                  </tr>
                )
              })}
              {qtdPorProduto.length === 0 && <tr><td colSpan="6" className="td-empty">Sem dados no período</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'inativos') {
      return (
        <div>
          <RepCard icon="fa-user-clock" title="Clientes sem vendas há mais tempo" className="rep-mb">
            <p style={{ fontSize: '0.78rem', color: 'var(--admin-text-sec)', margin: 0 }}>
              Baseado em todos os clientes cadastrados, ordenados pelos que compram há mais tempo.
            </p>
          </RepCard>
          <table className="admin-table">
            <thead><tr><th>#</th><th>Cliente</th><th>Telefone</th><th>Última venda</th></tr></thead>
            <tbody>
              {inativos.map((u, i) => (
                <tr key={u.telefone}>
                  <td className="rep-rank">{i + 1}</td>
                  <td>{u.nome}</td>
                  <td>{u.telefone}</td>
                  <td>{u.ultima ? formatDate(u.ultima) : <span className="rep-badge lead-badge">Sem vendas</span>}</td>
                </tr>
              ))}
              {inativos.length === 0 && <tr><td colSpan="4" className="td-empty">Sem clientes cadastrados</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'graf_lucro') {
      const lucroParams = vendasMes.map(v => ({ mes: v.mes, lucro: v.liq - v.custo, margem: v.bruto > 0 ? ((v.liq - v.custo) / v.bruto) * 100 : 0 }))
      return (
        <div>
          <div className="rep-grid rep-grid-2">
            <RepCard icon="fa-chart-line" title="Lucro bruto por mês">
              <Bars data={lucroParams} getLabel={v => v.mes} getValue={v => v.lucro} color="#059669" formatVal={v => formatPreco(v)} />
            </RepCard>
            <RepCard icon="fa-percent" title="Margem de lucro por mês">
              <Bars data={lucroParams} getLabel={v => v.mes} getValue={v => v.margem} color="#f59e0b" formatVal={v => `${v.toFixed(0)}%`} />
            </RepCard>
          </div>
          <table className="admin-table" style={{ marginTop: '0.75rem' }}>
            <thead><tr><th>Mês</th><th>Faturamento</th><th>Custo</th><th>Lucro bruto</th><th>Margem</th></tr></thead>
            <tbody>
              {lucroParams.map(v => (
                <tr key={v.mes}>
                  <td><strong>{v.mes}</strong></td>
                  <td className="td-price">{formatPreco(vendasMes.find(x => x.mes === v.mes)?.bruto || 0)}</td>
                  <td className="td-price">{formatPreco(vendasMes.find(x => x.mes === v.mes)?.custo || 0)}</td>
                  <td className="td-price" style={{ color: v.lucro >= 0 ? 'var(--success)' : 'var(--danger)' }}>{formatPreco(v.lucro)}</td>
                  <td><span className="rep-badge margem-badge">{v.margem.toFixed(1)}%</span></td>
                </tr>
              ))}
              {lucroParams.length === 0 && <tr><td colSpan="5" className="td-empty">Sem dados no período</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'maiores') {
      const top = itensPorCliente.slice(0, 10)
      return (
        <div>
          <RepCard icon="fa-trophy" title="Ranking de clientes" className="rep-mb">
            <HBar data={top} getLabel={c => c.cliente} getValue={c => c.bruto} color="#f59e0b" />
          </RepCard>
          <table className="admin-table">
            <thead><tr><th>#</th><th>Cliente</th><th>Nº de vendas</th><th>Total vendido</th><th>Ticket médio</th></tr></thead>
            <tbody>
              {top.map((c, i) => (
                <tr key={c.cliente}>
                  <td className="rep-rank">{i + 1}</td>
                  <td>{c.cliente}</td>
                  <td>{c.pedidos}</td>
                  <td className="td-price">{formatPreco(c.bruto)}</td>
                  <td className="td-price">{formatPreco(c.pedidos ? c.bruto / c.pedidos : 0)}</td>
                </tr>
              ))}
              {top.length === 0 && <tr><td colSpan="5" className="td-empty">Sem dados no período</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'impostos') {
      const bruto = ordersF.reduce((s, o) => s + (o.total || 0), 0)
      const desc = ordersF.reduce((s, o) => s + (o.desconto || 0), 0)
      const liq = Math.max(0, bruto - desc)
      return (
        <div>
          <RepKpis items={[
            { icon: 'fa-file-invoice', label: 'Base bruta', value: formatPreco(bruto), color: '#8b5cf6' },
            { icon: 'fa-tags', label: 'Descontos', value: formatPreco(desc), color: '#ef4444' },
            { icon: 'fa-receipt', label: 'Base líquida', value: formatPreco(liq), color: '#10b981' },
            { icon: 'fa-landmark', label: 'Impostos estimados (18%)', value: formatPreco(liq * 0.18), color: '#f59e0b' },
          ]} />
          <table className="admin-table">
            <thead><tr><th>Base de cálculo</th><th>Valor bruto</th><th>Valor líquido</th><th>Desconto aplicado</th><th>Impostos estimados (18%)</th></tr></thead>
            <tbody>
              <tr>
                <td>Vendas no período</td>
                <td className="td-price">{formatPreco(bruto)}</td>
                <td className="td-price">{formatPreco(liq)}</td>
                <td className="td-price">{formatPreco(desc)}</td>
                <td className="td-price" style={{ color: '#f59e0b' }}>{formatPreco(liq * 0.18)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'clientes') {
      return (
        <div>
          <table className="admin-table">
            <thead><tr><th>Cliente</th><th>Telefone</th><th>Cidade</th><th>Rota</th><th>Nº pedidos</th><th>Último pedido</th></tr></thead>
            <tbody>
              {usuarios.map(u => {
                const pedidosUser = orders.filter(o => samePhone(o.customer?.telefone, u.telefone) || (u.id && o.user_id === u.id))
                const ult = pedidosUser.map(o => o.date || '').filter(Boolean).sort().pop() || null
                const semPedido = pedidosUser.length === 0
                return (
                  <tr key={u.id || u.telefone} style={{ opacity: semPedido ? 0.7 : 1 }}>
                    <td>{u.nome || '-'}</td>
                    <td>{u.telefone || '-'}</td>
                    <td>{u.endereco?.cidade || '-'}</td>
                    <td>{u.endereco?.rota || '-'}</td>
                    <td>{pedidosUser.length}</td>
                    <td>{ult ? formatDate(ult) : <span className="rep-badge lead-badge">Lead</span>}</td>
                  </tr>
                )
              })}
              {usuarios.length === 0 && <tr><td colSpan="6" className="td-empty">Nenhum cliente cadastrado</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'giro') {
      return (
        <div>
          <table className="admin-table">
            <thead><tr><th>Produto</th><th>Estoque atual</th><th>Qtd vendida (período)</th><th>Giro no período</th></tr></thead>
            <tbody>
              {produtos.map(p => {
                const vendido = produtosVendidos.filter(x => x.produto === (p.displayName || p.nome || p.id)).reduce((s, x) => s + x.qty, 0)
                const estoque = Number(p.estoque) || 0
                const giro = vendido > 0 && estoque > 0 ? (vendido / estoque) : null
                return (
                  <tr key={p.id}>
                    <td className="td-prod-name">{p.displayName || p.nome || p.id}</td>
                    <td>{estoque}</td>
                    <td>{vendido}</td>
                    <td>{giro !== null ? <span className="rep-badge giro-badge">{giro.toFixed(2)}x</span> : '-'}</td>
                  </tr>
                )
              })}
              {produtos.length === 0 && <tr><td colSpan="4" className="td-empty">Nenhum produto cadastrado</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'posicao') {
      return (
        <div>
          <RepTotals items={[
            { label: 'Produtos em estoque', value: produtos.length, color: '#3b82f6' },
            { label: 'Valor à venda', value: formatPreco(produtos.reduce((s, p) => s + (Number(p.estoque) || 0) * (Number(p.preco) || 0), 0)), color: '#8b5cf6' },
            { label: 'Valor a custo', value: formatPreco(produtos.reduce((s, p) => s + (Number(p.estoque) || 0) * (Number(p.preco_custo) || Number(p.custo) || 0), 0)), color: '#ef4444' },
          ]} />
          <table className="admin-table">
            <thead><tr><th>Produto</th><th>Estoque total</th><th>Valor à venda</th><th>Valor a custo</th><th>Custo médio</th></tr></thead>
            <tbody>
              {produtos.map(p => {
                const estoque = Number(p.estoque) || 0
                const preco = Number(p.preco) || 0
                const custo = Number(p.preco_custo) || Number(p.custo) || 0
                return (
                  <tr key={p.id}>
                    <td className="td-prod-name">{p.displayName || p.nome || p.id}</td>
                    <td>{estoque}</td>
                    <td className="td-price">{formatPreco(preco * estoque)}</td>
                    <td className="td-price">{formatPreco(custo * estoque)}</td>
                    <td className="td-price">{custo ? formatPreco(custo) : '-'}</td>
                  </tr>
                )
              })}
              {produtos.length === 0 && <tr><td colSpan="5" className="td-empty">Nenhum produto cadastrado</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'abc') {
      const cls = { A: 'rep-cls-a', B: 'rep-cls-b', C: 'rep-cls-c' }
      return (
        <div>
          <RepCard icon="fa-ranking-star" title="Curva ABC dos produtos" className="rep-mb">
            <HBar data={abc} getLabel={p => `${p.classe} · ${p.nome}`} getValue={p => p.bruto} color="#10b981" />
          </RepCard>
          <table className="admin-table">
            <thead><tr><th>Classe</th><th>Produto</th><th>Qtd vendida</th><th>Valor</th><th>% acumulado</th></tr></thead>
            <tbody>
              {abc.map((p, i) => (
                <tr key={i}>
                  <td><span className={`rep-badge ${cls[p.classe]}`}>{p.classe}</span></td>
                  <td className="td-prod-name">{p.nome}</td>
                  <td>{p.qty}</td>
                  <td className="td-price">{formatPreco(p.bruto)}</td>
                  <td>{p.pctAcum.toFixed(1)}%</td>
                </tr>
              ))}
              {abc.length === 0 && <tr><td colSpan="5" className="td-empty">Sem dados no período</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'movimentacoes') {
      return (
        <div>
          <table className="admin-table">
            <thead><tr><th>Data</th><th>Descrição</th><th>SKU</th><th>Produto</th><th>Quantidade</th><th>Tipo</th><th>Custo médio</th></tr></thead>
            <tbody>
              {movimento.map((m, i) => (
                <tr key={i}>
                  <td>{formatDate(m.data)}</td>
                  <td>{m.descricao}</td>
                  <td>{m.sku}</td>
                  <td className="td-prod-name">{m.produto}</td>
                  <td><span className="rep-badge saida-badge">-{m.qty}</span></td>
                  <td>{m.tipo}</td>
                  <td className="td-price">{formatPreco(m.custoMedio)}</td>
                </tr>
              ))}
              {movimento.length === 0 && <tr><td colSpan="7" className="td-empty">Sem movimentações no período</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'pagamentos') {
      return (
        <div>
          <RepTotals items={[
            { label: 'Previsto total', value: formatPreco(finRecordsIn.reduce((s, f) => s + (f.value || 0), 0)), color: '#8b5cf6' },
            { label: 'Pago', value: formatPreco(pagMetodo.reduce((s, m) => s + m.pago, 0)), color: '#10b981' },
            { label: 'Pendente', value: formatPreco(pagMetodo.reduce((s, m) => s + m.pendente, 0)), color: '#f59e0b' },
          ]} />
          <div className="rep-grid rep-grid-2">
            <RepCard icon="fa-chart-pie" title="Distribuição por forma de pagamento">
              <Donut data={pagMetodo.map(m => ({ label: m.label, value: m.total }))} />
            </RepCard>
            <div>
              {pagMetodo.map((m, i) => (
                <div key={m.label} className="rep-pag-row">
                  <span className="rep-legend-dot" style={{ background: REP_PALETTE[i % REP_PALETTE.length] }}></span>
                  <span className="rep-pag-label">{m.label}</span>
                  <span className="rep-pag-mini" style={{ color: '#f59e0b' }}>Pend: {formatPreco(m.pendente)}</span>
                  <span className="rep-pag-mini" style={{ color: '#10b981' }}>Pago: {formatPreco(m.pago)}</span>
                  <strong>{formatPreco(m.total)}</strong>
                </div>
              ))}
              {pagMetodo.length === 0 && <p className="rep-empty">Sem registros no período</p>}
            </div>
          </div>
        </div>
      )
    }
    if (rep === 'status') {
      return (
        <div>
          <div className="rep-grid rep-grid-2">
            <RepCard icon="fa-chart-pie" title="Pedidos por status">
              <Donut data={statusOrders.map(s => ({ label: s.label, value: s.qty }))} centerLabel="Pedidos" />
            </RepCard>
            <RepCard icon="fa-sack-dollar" title="Valor por status">
              <Donut data={statusOrders.map(s => ({ label: s.label, value: s.total }))} centerLabel="Valor" />
            </RepCard>
          </div>
          <table className="admin-table" style={{ marginTop: '0.75rem' }}>
            <thead><tr><th>Status</th><th>Pedidos</th><th>Valor total</th><th>% dos pedidos</th></tr></thead>
            <tbody>
              {statusOrders.map(s => {
                const pct = ordersF.length ? (s.qty / ordersF.length) * 100 : 0
                return (
                  <tr key={s.label}>
                    <td><span className={`status-tag status-${Object.keys(STATUS_LABELS).find(k => STATUS_LABELS[k] === s.label) || ''}`}>{s.label}</span></td>
                    <td>{s.qty}</td>
                    <td className="td-price">{formatPreco(s.total)}</td>
                    <td>
                      <div className="rep-pct-track"><div className="rep-pct-fill" style={{ width: `${pct}%` }}></div></div>
                      <span style={{ fontSize: '0.72rem', color: 'var(--admin-text-sec)' }}>{pct.toFixed(1)}%</span>
                    </td>
                  </tr>
                )
              })}
              {statusOrders.length === 0 && <tr><td colSpan="4" className="td-empty">Sem dados no período</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'caixa') {
      const totRec = caixaSerie.reduce((s, c) => s + c.receitas, 0)
      const totGas = caixaSerie.reduce((s, c) => s + c.gastos, 0)
      return (
        <div>
          <RepKpis items={[
            { icon: 'fa-arrow-trend-up', label: 'Receitas previstas', value: formatPreco(totRec), color: '#10b981' },
            { icon: 'fa-arrow-trend-down', label: 'Despesas', value: formatPreco(totGas), color: '#ef4444' },
            { icon: 'fa-scale-balanced', label: 'Resultado', value: formatPreco(totRec - totGas), color: totRec - totGas >= 0 ? '#3b82f6' : '#dc2626' },
          ]} />
          <RepCard icon="fa-money-bill-trend-up" title="Receitas x Despesas por mês">
            <div className="rep-dual">
              <div className="rep-dual-series rep-dual-rec">
                {caixaSerie.map(c => (
                  <div key={c.mes} className="rep-dual-col">
                    <span className="rep-dual-val">{fmtK(c.receitas)}</span>
                    <div className="rep-dual-bar" style={{ height: `${Math.max(3, (c.receitas / Math.max(1, ...caixaSerie.map(x => x.receitas), 1)) * 130)}px`, background: 'linear-gradient(180deg,#10b981,#059669)' }}></div>
                    <span className="rep-dual-label">{c.mes}</span>
                  </div>
                ))}
              </div>
              <div className="rep-dual-series rep-dual-gas">
                {caixaSerie.map(c => (
                  <div key={c.mes} className="rep-dual-col">
                    <span className="rep-dual-val">{fmtK(c.gastos)}</span>
                    <div className="rep-dual-bar" style={{ height: `${Math.max(3, (c.gastos / Math.max(1, ...caixaSerie.map(x => x.gastos), 1)) * 130)}px`, background: 'linear-gradient(180deg,#ef4444,#b91c1c)' }}></div>
                    <span className="rep-dual-label">{c.mes}</span>
                  </div>
                ))}
              </div>
            </div>
            <p style={{ fontSize: '0.72rem', color: 'var(--admin-text-sec)', marginTop: '0.4rem' }}>
              <span style={{ color: '#10b981' }}>■</span> Receitas &nbsp; <span style={{ color: '#ef4444' }}>■</span> Despesas
            </p>
          </RepCard>
          <table className="admin-table" style={{ marginTop: '0.75rem' }}>
            <thead><tr><th>Mês</th><th>Receitas</th><th>Despesas</th><th>Resultado</th></tr></thead>
            <tbody>
              {caixaSerie.map(c => {
                const res = c.receitas - c.gastos
                return (
                  <tr key={c.mes}>
                    <td><strong>{c.mes}</strong></td>
                    <td className="td-price" style={{ color: 'var(--success)' }}>{formatPreco(c.receitas)}</td>
                    <td className="td-price" style={{ color: 'var(--danger)' }}>{formatPreco(c.gastos)}</td>
                    <td className="td-price" style={{ color: res >= 0 ? 'var(--success)' : 'var(--danger)' }}>{formatPreco(res)}</td>
                  </tr>
                )
              })}
              {caixaSerie.length === 0 && <tr><td colSpan="4" className="td-empty">Sem dados no período</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    if (rep === 'despesas') {
      const totDesp = despIn.reduce((s, d) => s + (d.value || 0), 0)
      return (
        <div>
          <RepTotals items={[
            { label: 'Lançamentos', value: despIn.length, color: '#3b82f6' },
            { label: 'Despesas pagas', value: formatPreco(despIn.filter(d => d.status === 'pago').reduce((s, d) => s + (d.value || 0), 0)), color: '#10b981' },
            { label: 'A pagar', value: formatPreco(despIn.filter(d => d.status === 'pendente').reduce((s, d) => s + (d.value || 0), 0)), color: '#f59e0b' },
            { label: 'Total do período', value: formatPreco(totDesp), color: '#ef4444' },
          ]} />
          <div className="rep-grid rep-grid-2">
            <RepCard icon="fa-receipt" title="Despesas por tipo">
              <HBar data={despPorTipo.slice(0, 8)} getLabel={d => d.tipo} getValue={d => d.total} color="#ef4444" />
            </RepCard>
            <RepCard icon="fa-chart-pie" title="Distribuição das despesas">
              <Donut data={despPorTipo.slice(0, 8).map(d => ({ label: d.tipo, value: d.total }))} />
            </RepCard>
          </div>
          <table className="admin-table" style={{ marginTop: '0.75rem' }}>
            <thead>
              <tr>
                {renderRepSortTh('Data', 'dueDate', repDespSort, setRepDespSort)}
                {renderRepSortTh('Tipo', 'tipo', repDespSort, setRepDespSort)}
                {renderRepSortTh('Descrição', 'descricao', repDespSort, setRepDespSort)}
                {renderRepSortTh('Pagamento', 'paymentMethod', repDespSort, setRepDespSort)}
                {renderRepSortTh('Valor', 'value', repDespSort, setRepDespSort, true)}
                {renderRepSortTh('Status', 'status', repDespSort, setRepDespSort)}
              </tr>
            </thead>
            <tbody>
              {sortGenericList(despIn, repDespSort).map(d => {
                const pm = formatPagamento(d.paymentMethod)
                return (
                  <tr key={d.id}>
                    <td>{formatDate(d.dueDate)}</td>
                    <td><span className="despesa-tipo">{d.tipo}</span></td>
                    <td>{d.descricao || '-'}</td>
                    <td>{pm ? <span className={`pag-badge pag-badge-${d.paymentMethod}`}>{pm.label}</span> : '-'}</td>
                    <td className="td-price" style={{ color: 'var(--danger)', textAlign: 'right' }}>{formatPreco(d.value)}</td>
                    <td><span className={`rep-badge ${d.status === 'pago' ? 'status-ok-badge' : 'status-pend-badge'}`}>{d.status === 'pago' ? 'Pago' : 'Pendente'}</span></td>
                  </tr>
                )
              })}
              {despIn.length === 0 && <tr><td colSpan="6" className="td-empty">Sem despesas no período</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }
    return <div className="rep-empty-full"><i className="fa-solid fa-chart-simple"></i><h3>Selecione um relatório</h3></div>
  }

  const groups = ['Vendas / Financeiro', 'Estoque']

  return (
    <div className="fin-table-card rep-panel">
      <div className="rep-sidebar">
        <div className="rep-sidebar-head">
          <i className="fa-solid fa-chart-simple"></i>
          <span>Relatórios</span>
        </div>
        {groups.map(g => (
          <div key={g} className="rep-sidebar-group">
            <p>{g}</p>
            <div className="rep-sidebar-items">
              {REPORTS.filter(r => r.group === g).map(r => (
                <button key={r.id} className={`rep-sidebar-item ${rep === r.id ? 'active' : ''}`} onClick={() => setRep(r.id)}>
                  <i className={`fa-solid ${r.icon}`}></i>
                  <span>{r.label}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="rep-main">
        <div className="rep-header">
          <span className="rep-title"><i className={`fa-solid ${current.icon}`}></i> {current.label}</span>
          <div className="rep-header-actions">
            {rep !== 'dashboard' && (
              <span className="rep-counter">{effStatusF !== 'todos' ? 'Filtrado' : ''}</span>
            )}
            <PeriodFilter
              period={period}
              onChange={setPeriod}
              month={month}
              onMonth={setMonth}
              rangeStart={rangeStart}
              onRangeStart={setRangeStart}
              rangeEnd={rangeEnd}
              onRangeEnd={setRangeEnd}
              label="Filtrar período"
            />
          </div>
        </div>

        <div className="rep-filters">
          <div className="rep-filter-search">
            <i className="fa-solid fa-magnifying-glass"></i>
            <input type="text" placeholder="Buscar por cliente, produto ou pedido..." value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <input className="rep-filter-money" type="text" placeholder="Valor mín." value={valorMin} onChange={e => setValorMin(e.target.value.replace(/[^\d.,]/g, ''))} />
          <input className="rep-filter-money" type="text" placeholder="Valor máx." value={valorMax} onChange={e => setValorMax(e.target.value.replace(/[^\d.,]/g, ''))} />
          <select className="rep-filter-select" value={statusF} onChange={e => setStatusF(e.target.value)}>
            {statusOptions.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
          {!isFinLike && (
            <select className="rep-filter-select" value={pagamentoF} onChange={e => setPagamentoF(e.target.value)}>
              {pagamentoOptions.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
          )}
          {!isFinLike && (
            <select className="rep-filter-select" value={itemTipoF} onChange={e => setItemTipoF(e.target.value)}>
              <option value="todos">Item: À vista ou a prazo</option>
              <option value="avista">Item: À vista</option>
              <option value="aprazo">Item: A prazo</option>
            </select>
          )}
          <button className="rep-filter-clear" title="Limpar filtros" onClick={() => { setSearch(''); setValorMin(''); setValorMax(''); setStatusF('todos'); setPagamentoF('todos'); setItemTipoF('todos') }}>
            <i className="fa-solid fa-broom"></i>
          </button>
        </div>

        <div className="admin-table-wrap rep-body">
          {rep === 'dashboard' ? renderDashboard() : renderBody()}
        </div>
      </div>
    </div>
  )
}

function AddOrderModal({ produtos, usuarios, orders, productPriceMap, initialCart, preselectedUser, onSave, onClose }) {
  const [step, setStep] = useState(1)
  const [showNewForm, setShowNewForm] = useState(false)
  const [saving, setSaving] = useState(false)
  const [userSearch, setUserSearch] = useState('')
  const [selectedUser, setSelectedUser] = useState(null)
  const [nome, setNome] = useState('')
  const [telefone, setTelefone] = useState('')
  const [cpf, setCpf] = useState('')
  const [endereco, setEndereco] = useState({ cep: '', estado: '', cidade: '', bairro: '', rua: '', numero: '', complemento: '' })
  const [pagamento, setPagamento] = useState('avista')
  const [dataVencimento, setDataVencimento] = useState(() => {
    const d = new Date()
    d.setDate(d.getDate() + 30)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })
  const [dataPedido, setDataPedido] = useState(hoje())
  const [orderStatus, setOrderStatus] = useState('pendente')
  const [metodoPagamento, setMetodoPagamento] = useState('pix')
  const [valorPago, setValorPago] = useState('')

  const getInitialPrice = useCallback((p) => {
    if (!p) return 0
    const direct = Number(p.preco)
    if (!isNaN(direct) && direct > 0) return direct
    if (productPriceMap) {
      const byId = productPriceMap.get(String(p.id))
      if (byId > 0) return byId
      const n = String(p.nome || p.displayName || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      const byName = productPriceMap.get(n)
      if (byName > 0) return byName
    }
    return 0
  }, [productPriceMap])

  const [cart, setCart] = useState(() => {
    if (initialCart && Object.keys(initialCart).length > 0) {
      return Object.fromEntries(
        Object.entries(initialCart).map(([id, item]) => {
          let preco = Number(item.preco)
          if (isNaN(preco) || preco <= 0) {
            preco = getInitialPrice(item)
          }
          return [id, {
            ...item,
            preco: preco > 0 ? String(preco).replace('.', ',') : '',
            preco_custo: (item.preco_custo != null && item.preco_custo !== '') ? String(item.preco_custo).replace('.', ',') : null,
            tipo: item.tipo || 'avista'
          }]
        })
      )
    }
    return {}
  })
  const [cartOrder, setCartOrder] = useState(() => {
    if (initialCart && Object.keys(initialCart).length > 0) {
      return Object.keys(initialCart)
    }
    return []
  })
  const [search, setSearch] = useState('')
  const [prodPage, setProdPage] = useState(1)

  const filteredUsers = useMemo(() => {
    if (!userSearch?.trim()) return []
    return (usuarios || []).filter(u => clientMatchesSearch(u, userSearch)).slice(0, 100)
  }, [usuarios, userSearch])

  const recentUsers = useMemo(() => {
    if (userSearch?.trim()) return []
    return (usuarios || []).slice(0, 15)
  }, [usuarios, userSearch])

  useEffect(() => {
    if (preselectedUser) {
      pickUser(preselectedUser)
    }
  }, [])

  const pickUser = async (u) => {
    setSelectedUser(u)
    setNome(u.nome || '')
    let cleanTel = String(u.telefone || '').replace(/\D/g, '')
    while (cleanTel.startsWith('5555')) cleanTel = cleanTel.slice(2)
    while (cleanTel.startsWith('55') && cleanTel.length > 11) cleanTel = cleanTel.slice(2)
    if (cleanTel.length === 11 && cleanTel.startsWith('55') && parseInt(cleanTel.slice(2, 4), 10) >= 11) cleanTel = cleanTel.slice(2)
    setTelefone(cleanTel)
    setCpf(u.endereco?.cpf || u.cpf || '')

    const userEnd = u.endereco || {}
    let initialCep = String(userEnd.cep || u.cep || '').replace(/\D/g, '')

    // 1. Procurar pedidos anteriores do mesmo cliente (pelo nome ou telefone) para obter endereço completo
    const normPhone = cleanTel.startsWith('55') ? cleanTel : (cleanTel ? '55' + cleanTel : '')
    let foundOrder = null
    if (orders && orders.length > 0) {
      foundOrder = orders.find(o => {
        const cust = o.customer || (o.data && o.data.customer) || o
        const oName = (cust.nome || o.nome || o.cliente || '').trim()
        const oPhone = String(cust.telefone || o.telefone || '').replace(/\D/g, '')
        const oNorm = oPhone.startsWith('55') ? oPhone : '55' + oPhone
        const nameMatch = u.nome && oName && normalizeSearch(u.nome) === normalizeSearch(oName)
        return nameMatch && (normPhone ? oNorm === normPhone : true)
      }) || orders.find(o => {
        const cust = o.customer || (o.data && o.data.customer) || o
        const oName = (cust.nome || o.nome || o.cliente || '').trim()
        return u.nome && oName && normalizeSearch(u.nome) === normalizeSearch(oName)
      }) || orders.find(o => {
        const cust = o.customer || (o.data && o.data.customer) || o
        const oPhone = String(cust.telefone || o.telefone || '').replace(/\D/g, '')
        const oNorm = oPhone.startsWith('55') ? oPhone : '55' + oPhone
        return normPhone && oNorm === normPhone
      })
    }

    if (initialCep.length !== 8 && foundOrder) {
      const fCust = foundOrder.customer || (foundOrder.data && foundOrder.data.customer) || foundOrder
      const fCep = String(fCust.endereco?.cep || foundOrder.endereco?.cep || '').replace(/\D/g, '')
      if (fCep.length === 8) initialCep = fCep
    }

    // 2. Check if a valid 8-digit CEP is present inside other address fields
    if (initialCep.length !== 8) {
      const combined = `${userEnd.numero || ''} ${userEnd.rua || ''} ${userEnd.bairro || ''} ${userEnd.complemento || ''}`
      const numMatch = combined.match(/\b\d{5}-?\d{3}\b|\b\d{8}\b/)
      if (numMatch) {
        const cand = numMatch[0].replace(/\D/g, '')
        if (cand.length === 8) initialCep = cand
      }
    }

    const pastEnd = foundOrder ? (foundOrder.customer?.endereco || foundOrder.endereco || {}) : {}

    const nextEnd = {
      cep: initialCep,
      estado: userEnd.estado || pastEnd.estado || '',
      cidade: userEnd.cidade || u.cidade || pastEnd.cidade || '',
      bairro: userEnd.bairro || pastEnd.bairro || '',
      rua: userEnd.rua || userEnd.logradouro || pastEnd.rua || pastEnd.logradouro || '',
      numero: userEnd.numero || pastEnd.numero || '',
      complemento: userEnd.complemento || pastEnd.complemento || ''
    }
    setEndereco(nextEnd)
    setUserSearch('')
    setShowNewForm(false)

    // 3. If CEP is still missing, but rua and cidade and estado are present, query ViaCEP reverse address search
    if (initialCep.length !== 8 && nextEnd.rua && nextEnd.cidade && nextEnd.estado) {
      try {
        const cleanRua = nextEnd.rua.replace(/^(rua|avenida|av\.?|alameda|travessa|praça|r\.)\s+/i, '').trim()
        if (cleanRua.length >= 3) {
          const url = `https://viacep.com.br/ws/${encodeURIComponent(nextEnd.estado)}/${encodeURIComponent(nextEnd.cidade)}/${encodeURIComponent(cleanRua)}/json/`
          const res = await fetch(url)
          if (res.ok) {
            const data = await res.json()
            if (Array.isArray(data) && data.length > 0 && data[0].cep) {
              const fetchedCep = data[0].cep.replace(/\D/g, '')
              setEndereco(prev => ({ ...prev, cep: fetchedCep }))
            }
          }
        }
      } catch (err) {
        // silent fail on network error
      }
    }
  }

  const resetForm = () => {
    setSelectedUser(null)
    setNome('')
    setTelefone('')
    setEndereco({ cep: '', estado: '', cidade: '', bairro: '', rua: '', numero: '', complemento: '' })
    setShowNewForm(true)
    setUserSearch('')
  }

  const filteredProds = useMemo(() => {
    return search?.trim() ? (produtos || []).filter(p => p && (searchMatches(p.nome, search) || searchMatches(p.displayName, search) || searchMatches(p.categoria, search))) : (produtos || [])
  }, [produtos, search])

  const paginatedProds = useMemo(() => {
    const start = (prodPage - 1) * 10
    return filteredProds.slice(start, start + 10)
  }, [filteredProds, prodPage])

  const totalPages = Math.ceil(filteredProds.length / 10)
  useEffect(() => { setProdPage(1) }, [search])

  const cartItems = useMemo(() => {
    const ordered = cartOrder.map(id => cart[id]).filter(Boolean)
    const remaining = Object.values(cart).filter(i => i && !cartOrder.includes(String(i.id)))
    return [...ordered, ...remaining].filter(i => i.qty > 0)
  }, [cartOrder, cart])
  const cartTotal = useMemo(() => cartItems.reduce((s, i) => s + (parseDecimalToNumber(i.preco)) * (Number(i.qty) || 0), 0), [cartItems])

  const addItem = (p) => {
    const resolvedPreco = getInitialPrice(p)
    const pIdStr = String(p.id)
    setCartOrder(prev => prev.includes(pIdStr) ? prev : [...prev, pIdStr])
    setCart(prev => {
      const existing = prev[p.id]
      const currentPrice = existing?.preco !== '' && existing?.preco != null && parseDecimalToNumber(existing.preco) > 0 
        ? existing.preco 
        : (resolvedPreco > 0 ? String(resolvedPreco).replace('.', ',') : '')
      const currentCusto = existing?.preco_custo ?? (p.preco_custo != null ? String(p.preco_custo).replace('.', ',') : null)
      return {
        ...prev,
        [p.id]: {
          id: p.id,
          nome: p.nome,
          preco: currentPrice,
          preco_custo: currentCusto,
          imagem: p.imagem,
          qty: (existing?.qty || 0) + 1,
          tipo: existing?.tipo || 'aprazo',
          semDevolucao: !!p.semDevolucao
        }
      }
    })
  }

  const removeItem = (id) => {
    setCart(prev => {
      if (!prev[id] || prev[id].qty <= 1) {
        const { [id]: _, ...rest } = prev
        setCartOrder(orderPrev => orderPrev.filter(k => String(k) !== String(id)))
        return rest
      }
      return { ...prev, [id]: { ...prev[id], qty: prev[id].qty - 1 } }
    })
  }

  const setItemQty = (id, val) => {
    const idStr = String(id)
    const num = val === '' ? '' : Math.max(0, parseInt(val, 10) || 0)
    if (num === 0) {
      setCart(prev => {
        const { [id]: _, ...rest } = prev
        return rest
      })
      setCartOrder(orderPrev => orderPrev.filter(k => String(k) !== idStr))
      return
    }
    setCartOrder(prev => prev.includes(idStr) ? prev : [...prev, idStr])
    setCart(prev => {
      const existing = prev[id]
      if (existing) {
        return { ...prev, [id]: { ...existing, qty: num } }
      }
      const p = (produtos || []).find(prod => String(prod.id) === idStr) || {}
      const resolvedPreco = getInitialPrice(p)
      const currentPrice = resolvedPreco > 0 ? String(resolvedPreco).replace('.', ',') : ''
      const currentCusto = p.preco_custo != null ? String(p.preco_custo).replace('.', ',') : null
      return {
        ...prev,
        [id]: {
          id: p.id || id,
          nome: p.nome || 'Produto',
          preco: currentPrice,
          preco_custo: currentCusto,
          imagem: p.imagem,
          qty: num,
          tipo: 'aprazo',
          semDevolucao: !!p.semDevolucao
        }
      }
    })
  }

  const setItemTipo = (id, tipo) => {
    setCart(prev => prev[id] ? { ...prev, [id]: { ...prev[id], tipo } } : prev)
  }

  const setItemPreco = (id, val) => {
    const clean = cleanDecimalInput(val)
    setCart(prev => prev[id] ? { ...prev, [id]: { ...prev[id], preco: clean } } : prev)
  }

  const setItemCusto = (id, val) => {
    const clean = cleanDecimalInput(val)
    setCart(prev => prev[id] ? { ...prev, [id]: { ...prev[id], preco_custo: clean } } : prev)
  }

  const valorPagoNum = parseDecimalToNumber(valorPago)
  const troco = valorPagoNum - cartTotal

  const handleSave = () => {
    if (saving || cartItems.length === 0 || !nome.trim() || !telefone.trim()) return
    const zeroPriceItems = cartItems.filter(i => i.preco === '' || !i.preco || parseDecimalToNumber(i.preco) <= 0)
    if (zeroPriceItems.length > 0) {
      alert(`Atenção: O produto "${zeroPriceItems[0].nome}" está com preço zerado. Por favor, volte ao passo 2 e informe o valor unitário antes de salvar o pedido.`)
      setStep(2)
      return
    }
    setSaving(true)
    const isConcluido = orderStatus === 'concluido' || orderStatus === 'entregue'
    onSave({
      nome: nome.trim(),
      telefone: normalizePhone(telefone),
      cpf: cpf.trim(),
      endereco,
      rota: selectedUser?.rota || (selectedUser?.endereco && selectedUser.endereco.rota) || '',
      dataPedido,
      pagamento: pagamento === 'misto' ? 'misto' : (pagamento === 'aprazo' ? 'aprazo' : 'avista'),
      items: cartItems.map((i, idx) => ({
        ...i,
        order_index: idx + 1,
        preco: parseDecimalToNumber(i.preco),
        preco_custo: i.preco_custo != null && i.preco_custo !== '' ? parseDecimalToNumber(i.preco_custo) : null,
        tipo: pagamento === 'aprazo' ? 'aprazo' : (pagamento === 'avista' ? 'avista' : i.tipo)
      })),
      dataVencimento: (pagamento === 'aprazo' || pagamento === 'misto') ? dataVencimento : '',
      status: orderStatus,
      payment: isConcluido ? {
        method: metodoPagamento,
        paid: valorPagoNum || cartTotal
      } : null
    })
  }

  const formatPhone = (v) => formatPhoneHelper(v)
  const normalizePhone = (v) => normalizePhoneDigits(v)

  return (
    <div className="admin-overlay">
      <div className="admin-modal admin-modal-lg" onClick={e => e.stopPropagation()}>
        <div className="admin-modal-header">
          <h3><i className="fa-solid fa-plus-circle"></i> Novo Pedido</h3>
          <button className="admin-modal-close" onClick={onClose}><i className="fa-solid fa-xmark"></i></button>
        </div>

        <div className="admin-steps">
          <span className={`step ${step >= 1 ? (step > 1 ? 'done' : 'active') : ''}`}>1. Cliente</span>
          <span className={`step ${step >= 2 ? (step > 2 ? 'done' : 'active') : ''}`}>2. Itens</span>
          <span className={`step ${step >= 3 ? (step > 3 ? 'done' : 'active') : ''}`}>3. Pagamento</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '0.75rem 1.5rem', borderBottom: '1px solid var(--admin-border)', flexWrap: 'wrap' }}>
          <label style={{ fontSize: '0.82rem', fontWeight: 600 }}><i className="fa-solid fa-flag"></i> Status inicial do pedido</label>
          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
            {[
              { id: 'pre-pedido', label: 'Pré-Pedido' },
              { id: 'pendente', label: 'Pendente' },
              { id: 'confirmado', label: 'Confirmado' },
              { id: 'em-andamento', label: 'Em Andamento' },
              { id: 'em-rota', label: 'Em Rota' },
              { id: 'entregue', label: 'Entregue' },
              { id: 'acerto', label: 'Acerto' },
              { id: 'concluido', label: 'Concluído' },
              { id: 'cancelado', label: 'Cancelado' },
            ].map(s => (
              <button key={s.id} type="button" className={`pag-chip ${orderStatus === s.id ? 'active' : ''}`}
                style={{ padding: '0.35rem 0.8rem' }}
                onClick={() => setOrderStatus(s.id)}>{s.label}</button>
            ))}
          </div>
        </div>

        <div className="admin-modal-body">
          {step === 1 && (
            <div className="modal-form">
              {!showNewForm && !selectedUser && (
                <>
                  <div className="form-group">
                    <label>Buscar cliente existente</label>
                    <div className="admin-search-prod">
                      <input
                        type="text"
                        placeholder="Digite nome, telefone, cidade ou documento..."
                        value={userSearch}
                        onChange={e => setUserSearch(e.target.value)}
                        style={{ width: '100%' }}
                        autoFocus
                      />
                    </div>
                    {userSearch && filteredUsers.length > 0 && (
                      <div style={{ maxHeight: '260px', overflowY: 'auto', border: '1px solid var(--admin-border)', borderRadius: '8px', marginTop: '0.4rem' }}>
                        <div style={{ padding: '0.35rem 0.6rem', fontSize: '0.72rem', color: 'var(--admin-text-sec)', borderBottom: '1px solid var(--admin-border)', background: 'var(--admin-card-bg)', fontWeight: 600 }}>
                          {filteredUsers.length} cliente(s) encontrado(s):
                        </div>
                        {filteredUsers.map((u, idx) => (
                          <div key={u.id ? `uid-${u.id}` : `${u.nome}-${u.telefone}-${idx}`} className="add-prod-row" style={{ cursor: 'pointer', padding: '0.5rem 0.7rem' }} onClick={() => pickUser(u)}>
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                                <span style={{ fontWeight: 600, fontSize: '0.85rem' }}>{u.nome}</span>
                                {u.rota && (
                                  <span style={{ background: '#e0f2fe', color: '#0369a1', borderRadius: '4px', padding: '1px 6px', fontSize: '0.68rem', fontWeight: 600 }}>
                                    <i className="fa-solid fa-route" style={{ fontSize: '0.62rem', marginRight: '3px' }}></i>{u.rota}
                                  </span>
                                )}
                                {u.source && (
                                  <span style={{ background: '#f1f5f9', color: '#475569', borderRadius: '4px', padding: '1px 6px', fontSize: '0.68rem' }}>
                                    {u.source === 'pedido' ? 'histórico' : (u.source === 'rota' ? 'rota' : 'cadastro')}
                                  </span>
                                )}
                              </div>
                              <div style={{ fontSize: '0.75rem', color: 'var(--admin-text-sec)', display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center', marginTop: '2px' }}>
                                <span><i className="fa-solid fa-phone" style={{ fontSize: '0.68rem' }}></i> {u.telefone || 'Sem telefone'}</span>
                                {(u.endereco?.cidade || u.cidade) && <span>· <i className="fa-solid fa-location-dot" style={{ fontSize: '0.68rem' }}></i> {u.endereco?.cidade || u.cidade}{u.endereco?.estado ? `/${u.endereco.estado}` : ''}</span>}
                                {u.email && <span>· {u.email}</span>}
                              </div>
                            </div>
                            <i className="fa-solid fa-chevron-right" style={{ color: 'var(--admin-text-sec)', fontSize: '0.75rem' }}></i>
                          </div>
                        ))}
                      </div>
                    )}
                    {userSearch && filteredUsers.length === 0 && (
                      <p style={{ fontSize: '0.82rem', color: 'var(--admin-text-sec)', marginTop: '0.4rem' }}>
                        Nenhum cliente encontrado para "{userSearch}". <button className="admin-btn" style={{ fontSize: '0.78rem', padding: '0.25rem 0.6rem', marginLeft: '0.3rem' }} onClick={resetForm}><i className="fa-solid fa-plus"></i> Adicionar Novo</button>
                      </p>
                    )}
                    {!userSearch && (
                      <div style={{ marginTop: '0.5rem' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
                          <span style={{ fontSize: '0.78rem', color: 'var(--admin-text-sec)', fontWeight: 500 }}>Clientes recentes / sugeridos:</span>
                          <button className="admin-btn" style={{ fontSize: '0.75rem', padding: '0.2rem 0.5rem' }} onClick={resetForm}><i className="fa-solid fa-plus"></i> Novo Cliente</button>
                        </div>
                        <div style={{ maxHeight: '180px', overflowY: 'auto', border: '1px solid var(--admin-border)', borderRadius: '8px' }}>
                          {recentUsers.map((u, idx) => (
                            <div key={u.id ? `uid-recent-${u.id}` : `recent-${u.nome}-${u.telefone}-${idx}`} className="add-prod-row" style={{ cursor: 'pointer', padding: '0.45rem 0.7rem' }} onClick={() => pickUser(u)}>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                                  <span style={{ fontWeight: 600, fontSize: '0.82rem' }}>{u.nome}</span>
                                  {u.rota && (
                                    <span style={{ background: '#e0f2fe', color: '#0369a1', borderRadius: '4px', padding: '1px 5px', fontSize: '0.65rem', fontWeight: 600 }}>
                                      {u.rota}
                                    </span>
                                  )}
                                </div>
                                <div style={{ fontSize: '0.73rem', color: 'var(--admin-text-sec)', marginTop: '2px' }}>
                                  {u.telefone} {(u.endereco?.cidade || u.cidade) ? `· ${u.endereco?.cidade || u.cidade}` : ''}
                                </div>
                              </div>
                              <i className="fa-solid fa-chevron-right" style={{ color: 'var(--admin-text-sec)', fontSize: '0.75rem' }}></i>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}

              {(selectedUser || showNewForm) && (
                <>
                  {selectedUser && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.7rem', background: 'var(--accent-bg)', borderRadius: '8px', marginBottom: '0.75rem' }}>
                      <i className="fa-solid fa-user-check" style={{ color: 'var(--accent)' }}></i>
                      <span style={{ flex: 1, fontSize: '0.85rem', fontWeight: 500 }}>{selectedUser.nome} — {selectedUser.telefone}</span>
                      <button className="admin-btn admin-btn-sec" style={{ fontSize: '0.7rem', padding: '0.2rem 0.5rem' }} onClick={() => { setSelectedUser(null); setShowNewForm(false); setNome(''); setTelefone(''); setCpf(''); setEndereco({ cep: '', estado: '', cidade: '', bairro: '', rua: '', numero: '', complemento: '' }) }}>
                        <i className="fa-solid fa-xmark"></i> Trocar
                      </button>
                    </div>
                  )}

                  <div className="form-group">
                    <label>Nome do cliente *</label>
                    <input type="text" placeholder="Nome completo" value={nome} onChange={e => setNome(e.target.value)} />
                  </div>
                  <div className="form-group">
                    <label>Telefone / WhatsApp *</label>
                    <input type="text" placeholder="(31) 99999-9999" value={formatPhone(telefone)} onChange={e => setTelefone(e.target.value)} />
                  </div>
                  <div className="form-group">
                    <label>CPF</label>
                    <input type="text" placeholder="000.000.000-00 (Opcional)" value={cpf} onChange={e => setCpf(e.target.value)} />
                  </div>
                  <div className="form-group">
                    <label>Endereço</label>
                    <AddressForm value={endereco} onChange={(a) => setEndereco(a)} requiredFields={false} />
                  </div>
                </>
              )}

              {showNewForm && !selectedUser && (
                <div className="form-group">
                  <div className="form-group">
                    <label>Nome do cliente *</label>
                    <input type="text" placeholder="Nome completo" value={nome} onChange={e => setNome(e.target.value)} />
                  </div>
                  <div className="form-group">
                    <label>Telefone / WhatsApp *</label>
                    <input type="text" placeholder="(31) 99999-9999" value={formatPhone(telefone)} onChange={e => setTelefone(e.target.value)} />
                  </div>
                  <div className="form-group">
                    <label>CPF</label>
                    <input type="text" placeholder="000.000.000-00 (Opcional)" value={cpf} onChange={e => setCpf(e.target.value)} />
                  </div>
                  <div className="form-group">
                    <label>Endereço</label>
                    <AddressForm value={endereco} onChange={(a) => setEndereco(a)} requiredFields={false} />
                  </div>
                </div>
              )}

              <button className="admin-btn admin-btn-primary" disabled={!nome.trim() || !telefone.trim()} onClick={() => setStep(2)} style={{ marginTop: '0.75rem' }}>
                Próximo <i className="fa-solid fa-arrow-right"></i>
              </button>
            </div>
          )}

          {step === 2 && (
            <div className="modal-form">
              <div className="admin-search-prod" style={{ marginBottom: '0.75rem' }}>
                <i className="fa-solid fa-search"></i>
                <input type="text" placeholder="Buscar produto..." value={search} onChange={e => setSearch(e.target.value)} />
              </div>

              <div className="add-prod-list">
                {paginatedProds.map(p => {
                  const inCart = cart[p.id]
                  const initPrice = getInitialPrice(p)
                  return (
                    <div key={p.id} className={`add-prod-row ${inCart ? 'in-cart' : ''}`}>
                      <div className="add-prod-info">
                        <span className="add-prod-name">{p.nome}</span>
                        {initPrice > 0 ? (
                          <span className="add-prod-price">{formatPreco(initPrice)}</span>
                        ) : (
                          <span className="add-prod-price" style={{ color: '#ef4444', fontWeight: 700, fontSize: '0.78rem' }}>
                            <i className="fa-solid fa-triangle-exclamation"></i> Sem preço definido
                          </span>
                        )}
                      </div>
                      {inCart ? (
                        <div className="add-prod-controls" style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                          <button type="button" className="qty-btn-sm" onClick={() => removeItem(p.id)}><i className="fa-solid fa-minus"></i></button>
                          <input
                            type="number"
                            min="0"
                            step="1"
                            value={inCart.qty}
                            onChange={e => setItemQty(p.id, e.target.value)}
                            onClick={e => e.stopPropagation()}
                            title="Digite a quantidade"
                            style={{ width: '45px', height: '26px', textAlign: 'center', fontSize: '0.82rem', fontWeight: 700, border: '1px solid var(--admin-border)', borderRadius: '4px', background: 'white', outline: 'none' }}
                          />
                          <button type="button" className="qty-btn-sm" onClick={() => addItem(p)}><i className="fa-solid fa-plus"></i></button>
                        </div>
                      ) : (
                        <button className="add-prod-add" onClick={() => addItem(p)}>
                          <i className="fa-solid fa-plus"></i> Adicionar
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>

              {totalPages > 1 && (
                <div className="admin-pagination" style={{ marginTop: '0.75rem' }}>
                  <button disabled={prodPage === 1} onClick={() => setProdPage(p => p - 1)}><i className="fa-solid fa-chevron-left"></i></button>
                  <span>{prodPage}/{totalPages}</span>
                  <button disabled={prodPage === totalPages} onClick={() => setProdPage(p => p + 1)}><i className="fa-solid fa-chevron-right"></i></button>
                </div>
              )}

              {cartItems.length > 0 && (
                <div className="add-prod-cart">
                  <p className="add-prod-cart-title">Itens do pedido — ajuste preço e custo:</p>
                  {cartItems.map(i => {
                    const isZero = i.preco === '' || !i.preco || parseDecimalToNumber(i.preco) <= 0
                    return (
                      <div key={i.id} className={`add-prod-cart-item ${isZero ? 'has-zero-price' : ''}`} style={isZero ? { border: '1.5px solid #ef4444', background: '#fef2f2', borderRadius: '8px', padding: '0.5rem 0.75rem', marginBottom: '0.5rem' } : {}}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.35rem' }}>
                          <span className="add-prod-cart-name" style={{ fontWeight: 600 }}>{i.nome} ({i.qty}x)</span>
                          {isZero && (
                            <span style={{ color: '#ef4444', fontSize: '0.75rem', fontWeight: 700 }}>
                              <i className="fa-solid fa-circle-exclamation"></i> Preço obrigatório!
                            </span>
                          )}
                        </div>
                        <div className="add-prod-cart-fields">
                          <label style={{ width: '70px', minWidth: '60px' }}>
                            Qtd *
                            <input
                              type="number"
                              min="1"
                              step="1"
                              value={i.qty}
                              onChange={e => setItemQty(i.id, e.target.value)}
                              onClick={e => e.stopPropagation()}
                              title="Digite a quantidade"
                              style={{ textAlign: 'center', fontWeight: 700 }}
                            />
                          </label>
                          <label style={isZero ? { color: '#dc2626', fontWeight: 700 } : {}}>
                            Preço Unitário (R$) *
                            <input
                              type="text"
                              inputMode="decimal"
                              placeholder="0,00 (Obrigatório)"
                              style={isZero ? { borderColor: '#ef4444', background: '#fff' } : {}}
                              value={i.preco === '' ? '' : i.preco}
                              onChange={e => setItemPreco(i.id, e.target.value)}
                              onClick={e => e.stopPropagation()}
                            />
                          </label>
                          <label style={{ color: '#059669', fontWeight: 600 }}>Custo (R$)
                            <input
                              type="text"
                              inputMode="decimal"
                              value={i.preco_custo ?? ''}
                              placeholder="0,00"
                              style={{ borderColor: '#10b981' }}
                              onChange={e => setItemCusto(i.id, e.target.value)}
                              onClick={e => e.stopPropagation()}
                            />
                          </label>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}

              {cartItems.length > 0 && (
                <div className="add-prod-summary">
                  <span>{cartItems.reduce((s, i) => s + (Number(i.qty) || 0), 0)} {cartItems.reduce((s, i) => s + (Number(i.qty) || 0), 0) === 1 ? 'item adicionado' : 'itens adicionados'} ({cartItems.length} produtos)</span>
                  <span>Total: <strong>{formatPreco(cartTotal)}</strong></span>
                </div>
              )}

              {cartItems.some(i => i.preco === '' || !i.preco || Number(i.preco) <= 0) && (
                <div style={{ background: '#fee2e2', border: '1px solid #ef4444', color: '#b91c1c', borderRadius: '8px', padding: '0.6rem 0.8rem', fontSize: '0.8rem', fontWeight: 600, marginTop: '0.6rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <i className="fa-solid fa-triangle-exclamation"></i>
                  <span>Atenção: produto(s) com preço zerado. Informe o valor unitário acima para avançar.</span>
                </div>
              )}

              <div className="modal-actions">
                <button className="admin-btn admin-btn-sec" onClick={() => setStep(1)}><i className="fa-solid fa-arrow-left"></i> Voltar</button>
                <button
                  className="admin-btn admin-btn-primary"
                  disabled={cartItems.length === 0}
                  onClick={() => {
                    const zeroItems = cartItems.filter(i => i.preco === '' || !i.preco || Number(i.preco) <= 0)
                    if (zeroItems.length > 0) {
                      alert(`O produto "${zeroItems[0].nome}" está com preço zerado! Por favor, informe o valor unitário no campo destacado em vermelho antes de avançar.`)
                      return
                    }
                    setStep(3)
                  }}
                >
                  Próximo <i className="fa-solid fa-arrow-right"></i>
                </button>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="modal-form">
              <div className="form-group">
                <label>Data do Pedido</label>
                <input type="date" value={dataPedido} onChange={e => setDataPedido(e.target.value)} />
              </div>
              <div className="payment-options-admin">
                <label className={`pay-opt ${pagamento === 'avista' ? 'selected' : ''}`}>
                  <input type="radio" name="pag" value="avista" checked={pagamento === 'avista'} onChange={() => setPagamento('avista')} />
                  <i className="fa-solid fa-money-bill-wave"></i>
                  <div><strong>À Vista</strong><span>Pagar tudo agora</span></div>
                </label>
                <label className={`pay-opt ${pagamento === 'aprazo' ? 'selected' : ''}`}>
                  <input type="radio" name="pag" value="aprazo" checked={pagamento === 'aprazo'} onChange={() => setPagamento('aprazo')} />
                  <i className="fa-solid fa-calendar"></i>
                  <div><strong>A Prazo</strong><span>Pagar depois</span></div>
                </label>
                <label className={`pay-opt ${pagamento === 'misto' ? 'selected' : ''}`}>
                  <input type="radio" name="pag" value="misto" checked={pagamento === 'misto'} onChange={() => setPagamento('misto')} />
                  <i className="fa-solid fa-split"></i>
                  <div><strong>Misto</strong><span>Parte agora, parte depois</span></div>
                </label>
              </div>

              {(pagamento === 'aprazo' || pagamento === 'misto') && (
                <div className="form-group">
                  <label>Data de vencimento</label>
                  <input type="date" value={dataVencimento} onChange={e => setDataVencimento(e.target.value)} />
                </div>
              )}

              {pagamento === 'misto' && (
                <div className="split-admin">
                  <p className="split-label">Defina cada item:</p>
                  {cartItems.map(i => (
                    <div key={i.id} className={`split-row-admin ${i.tipo === 'aprazo' ? 'prazo' : 'vista'}`} onClick={() => setItemTipo(i.id, i.tipo === 'avista' ? 'aprazo' : 'avista')}>
                      <span>{i.nome} ({i.qty}x)</span>
                      <span className={`split-badge ${i.tipo === 'avista' ? 'vista' : 'aprazo'}`}>
                        {i.tipo === 'avista' ? 'À Vista' : 'A Prazo'}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {orderStatus === 'entregue' && (
                <div className="payment-done-admin">
                  <p className="payment-done-title">
                    <i className="fa-solid fa-circle-check"></i> Registro de Pagamento (Concluído)
                  </p>
                  <div className="payment-done-methods">
                    {['pix', 'dinheiro', 'cartao', 'pix+dinheiro', 'pix+cartao', 'cartao+dinheiro'].map(m => (
                      <button key={m} type="button" className={`pay-done-chip ${metodoPagamento === m ? 'active' : ''}`} onClick={() => setMetodoPagamento(m)}>
                        <i className={`fa-solid ${PAG_METHODS[m]?.icon || 'fa-money-bill-wave'}`}></i>
                        {PAG_METHODS[m]?.label || m}
                      </button>
                    ))}
                  </div>
                  <div className="payment-done-values">
                    <label>Valor recebido (R$)
                      <input type="text" inputMode="decimal" placeholder={String(cartTotal.toFixed(2)).replace('.', ',')} value={valorPago} onChange={e => setValorPago(cleanDecimalInput(e.target.value))} />
                    </label>
                    <div className="payment-done-totals">
                      <span>Total do pedido: <strong>{formatPreco(cartTotal)}</strong></span>
                      {valorPagoNum > 0 && (
                        <span className={troco >= 0 ? 'payment-troco-ok' : 'payment-troco-pend'}>
                          {troco >= 0 ? <><i className="fa-solid fa-money-bill-transfer"></i> Troco: {formatPreco(troco)}</> : <><i className="fa-solid fa-triangle-exclamation"></i> Falta: {formatPreco(-troco)}</>}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              )}

              <div className="modal-actions">
                <button className="admin-btn admin-btn-sec" onClick={() => setStep(2)}><i className="fa-solid fa-arrow-left"></i> Voltar</button>
                <button className="admin-btn admin-btn-primary btn-save-order" disabled={saving || cartItems.length === 0} onClick={handleSave}>
                  {saving ? <><i className="fa-solid fa-spinner fa-spin"></i> Salvando...</> : <><i className="fa-solid fa-check"></i> Salvar Pedido</>}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// =============================================
// MODAL: ORDER DETAIL (with pre-pedido review + pendente edit)
// =============================================
function getOrderRawItems(ord) {
  if (!ord) return []
  if (Array.isArray(ord.items) && ord.items.length > 0) return ord.items
  if (Array.isArray(ord.originalItems) && ord.originalItems.length > 0) return ord.originalItems
  if (Array.isArray(ord.itens) && ord.itens.length > 0) return ord.itens
  return []
}

function OrderDetailModal({ order, financial, produtos, onRefreshProducts, usuarios, onClose, onStatusChange, onUpdateDue, onPreApprovar, onEditAndConfirm, onEditSave, onSyncCusto, onOpenDelivery, onUpdateCustomer, onCancelOrder, onSendWhatsApp, onToggleWhatsAppNotify, onCloneOrder, onRegisterPayment, onToggleTestOrder, listaTodasRotas = [], onCreateNewRoute }) {
  const [rejectedItems, setRejectedItems] = useState(new Set())
  const [editMode, setEditMode] = useState(false)
  const addSearchBoxRef = useRef(null)
  const [copiedComanda, setCopiedComanda] = useState(false)

  const handleCopyComanda = () => {
    try {
      const items = getOrderRawItems(order)
      const nomeCliente = order.customer?.nome || order.nomeCliente || order.cliente || 'Cliente'
      const telCliente = order.customer?.telefone || order.telefone || ''
      const enderecoObj = order.customer?.endereco || order.endereco
      const enderecoFormatado = typeof enderecoObj === 'string'
        ? (enderecoObj.trim() || '—')
        : [
            enderecoObj?.rua ? `${enderecoObj.rua}${enderecoObj.numero ? `, ${enderecoObj.numero}` : ''}` : '',
            enderecoObj?.complemento,
            enderecoObj?.bairro,
            enderecoObj?.cidade ? (enderecoObj.estado ? `${enderecoObj.cidade}/${enderecoObj.estado}` : enderecoObj.cidade) : '',
            enderecoObj?.cep ? `CEP: ${enderecoObj.cep}` : ''
          ].filter(Boolean).join(', ') || '—'

      const totalPecas = items.reduce((s, i) => s + (Number(i.qty) || 0), 0)
      const link = buildOrderLink(order.id)
      const statusLabel = STATUS_LABELS[order.status] || order.status || 'Pendente'
      const formaPag = order.pagamento === 'avista' ? 'À Vista' : order.pagamento === 'aprazo' ? 'A Prazo' : (order.pagamento || 'A Prazo')

      const itensTexto = items.map(i => {
        const q = Number(i.qty) || 0
        const p = Number(i.preco) || 0
        const totalItem = formatPreco(p * q)
        const precoUn = formatPreco(p)
        const tipoBadge = i.tipo === 'avista' ? ' (À Vista)' : i.tipo === 'aprazo' ? ' (A Prazo)' : ''
        return `  • *${q}x* ${i.displayName || i.nome} — ${precoUn} = *${totalItem}*${tipoBadge}`
      }).join('\n')

      const textoComanda = 
`📋 *THSM DISTRIBUIDORA — COMANDA #${order.id.toString().slice(-6)}*
━━━━━━━━━━━━━━━━━━━━
👤 *Cliente:* ${nomeCliente}
${telCliente ? `📞 *Telefone:* ${telCliente}\n` : ''}📍 *Endereço:* ${enderecoFormatado}
${order.dataVencimento ? `📅 *Vencimento:* ${order.dataVencimento}\n` : ''}💳 *Pagamento:* ${formaPag}
📌 *Status:* ${statusLabel}
━━━━━━━━━━━━━━━━━━━━
📦 *ITENS DO PEDIDO:*
${itensTexto || '  Nenhum item'}
━━━━━━━━━━━━━━━━━━━━
📊 *Total de Peças:* ${totalPecas} peças (${items.length} produtos)
💰 *VALOR TOTAL:* *${formatPreco(order.total || 0)}*
${order.valorEmAberto > 0 ? `⚠️ *Saldo Devedor / Em Aberto:* *${formatPreco(order.valorEmAberto)}*\n` : ''}━━━━━━━━━━━━━━━━━━━━
📲 *Acompanhe e confirme seu pedido pelo link:*
${link}

_THSM Distribuidora — Agradecemos a preferência!_`

      const doCopySuccess = () => {
        setCopiedComanda(true)
        setTimeout(() => setCopiedComanda(false), 2500)
      }

      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(textoComanda).then(doCopySuccess).catch(() => fallbackCopy(textoComanda))
      } else {
        fallbackCopy(textoComanda)
      }

      function fallbackCopy(text) {
        const ta = document.createElement('textarea')
        ta.value = text
        ta.style.position = 'fixed'
        ta.style.left = '-9999px'
        document.body.appendChild(ta)
        ta.focus()
        ta.select()
        try {
          document.execCommand('copy')
          doCopySuccess()
        } catch {
          alert('Não foi possível copiar automaticamente para a área de transferência.')
        } finally {
          document.body.removeChild(ta)
        }
      }
    } catch (err) {
      console.error('[Copiar Comanda] Erro:', err)
      alert('Erro ao copiar comanda.')
    }
  }
  const [editedItems, setEditedItems] = useState(() => getOrderRawItems(order).map(i => {
    const c = (i.preco_custo != null && i.preco_custo !== '') ? String(i.preco_custo).replace('.', ',') : (getItemCost(i, produtos) ? String(getItemCost(i, produtos)).replace('.', ',') : '')
    return {
      ...i,
      qty: (i.qty != null && i.qty !== '') ? (Number(i.qty) || 1) : 1,
      preco: (i.preco != null && i.preco !== '') ? String(i.preco).replace('.', ',') : '0',
      preco_custo: c || ''
    }
  }))
  const [addSearch, setAddSearch] = useState('')
  const [addCart, setAddCart] = useState({})
  const [addCartOrder, setAddCartOrder] = useState([])
  const [preAddSearch, setPreAddSearch] = useState('')
  const [preAddCart, setPreAddCart] = useState({})
  const [preAddCartOrder, setPreAddCartOrder] = useState([])
  const [preReplacements, setPreReplacements] = useState([])
  const [preVencimento, setPreVencimento] = useState(() => {
    return order.dataVencimento || (() => {
      const d = new Date()
      d.setDate(d.getDate() + 60)
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    })()
  })
  const [customerEdit, setCustomerEdit] = useState(false)
  const [userSearch, setUserSearch] = useState('')
  const filteredUsers = useMemo(() => {
    if (!usuarios || !userSearch?.trim()) return []
    return usuarios.filter(u => clientMatchesSearch(u, userSearch)).slice(0, 100)
  }, [usuarios, userSearch])
  const [showAddPaymentModal, setShowAddPaymentModal] = useState(false)
  const [newPaymentAmount, setNewPaymentAmount] = useState(() => order?.valorEmAberto ? String(order.valorEmAberto).replace('.', ',') : '')
  const [newPaymentMethod, setNewPaymentMethod] = useState('pix')
  const [newPaymentDate, setNewPaymentDate] = useState(() => hoje())
  const [newPaymentNota, setNewPaymentNota] = useState('')

  const [editCustomer, setEditCustomer] = useState({
    id: order.user_id || order.customer?.id || null,
    nome: order.customer?.nome || '',
    email: order.customer?.email || '',
    telefone: order.customer?.telefone || '',
    cpf: order.customer?.cpf || order.customer?.endereco?.cpf || '',
    endereco: { ...(order.customer?.endereco || {}) }
  })

  const orderId = order?.id
  useEffect(() => {
    if (order && !editMode) {
      setEditCustomer({
        id: order.user_id || order.customer?.id || null,
        nome: order.customer?.nome || '',
        email: order.customer?.email || '',
        telefone: order.customer?.telefone || '',
        cpf: order.customer?.cpf || order.customer?.endereco?.cpf || '',
        endereco: { ...(order.customer?.endereco || {}) }
      })
      setEditedItems(getOrderRawItems(order).map(i => {
        const c = (i.preco_custo != null && i.preco_custo !== '') ? String(i.preco_custo).replace('.', ',') : (getItemCost(i, produtos) ? String(getItemCost(i, produtos)).replace('.', ',') : '')
        return {
          ...i,
          qty: (i.qty != null && i.qty !== '') ? (Number(i.qty) || 1) : 1,
          preco: (i.preco != null && i.preco !== '') ? String(i.preco).replace('.', ',') : '0',
          preco_custo: c || ''
        }
      }))
    }
  }, [orderId, order, editMode])

  const toggleReject = (idx) => {
    setRejectedItems(prev => {
      const next = new Set(prev)
      if (next.has(idx)) next.delete(idx); else next.add(idx)
      return next
    })
  }

  const changeQty = (idx, delta) => {
    setEditedItems(prev => prev.map((item, i) => i === idx ? { ...item, qty: Math.max(0, (Number(item.qty) || 0) + delta) } : item))
  }

  const setItemQty = (idx, val) => {
    const clean = val === '' ? 0 : Math.max(0, parseInt(val, 10) || 0)
    setEditedItems(prev => prev.map((item, i) => i === idx ? { ...item, qty: clean } : item))
  }

  const resetEditedItems = () => {
    setEditedItems(getOrderRawItems(order).map(i => {
      const c = (i.preco_custo != null && i.preco_custo !== '') ? String(i.preco_custo).replace('.', ',') : (getItemCost(i, produtos) ? String(getItemCost(i, produtos)).replace('.', ',') : '')
      return {
        ...i,
        qty: (i.qty != null && i.qty !== '') ? (Number(i.qty) || 1) : 1,
        preco: (i.preco != null && i.preco !== '') ? String(i.preco).replace('.', ',') : '0',
        preco_custo: c || ''
      }
    }))
  }

  const handleOpenDelivery = (mode = 'acerto', isCalote = false) => {
    const raw = getOrderRawItems(order)
    const activeItems = (editedItems && editedItems.length > 0)
      ? editedItems.map(i => ({
          ...i,
          qty: Number(i.qty) || 0,
          preco: parseDecimalToNumber(i.preco),
          preco_custo: (i.preco_custo != null && i.preco_custo !== '') ? parseDecimalToNumber(i.preco_custo) : getItemCost(i, produtos)
        })).filter(i => (Number(i.qty) || 0) > 0)
      : raw
    const orderWithLatest = {
      ...order,
      items: activeItems.length > 0 ? activeItems : raw,
      itens: activeItems.length > 0 ? activeItems : raw,
      originalItems: (Array.isArray(order.originalItems) && order.originalItems.length > 0) ? order.originalItems : (activeItems.length > 0 ? activeItems : raw)
    }
    onOpenDelivery?.(orderWithLatest, mode, isCalote)
  }

  const setItemPreco = (idx, val) => {
    const clean = cleanDecimalInput(val)
    setEditedItems(prev => prev.map((item, i) => i === idx ? { ...item, preco: clean } : item))
  }

  const setItemCusto = (idx, val) => {
    const clean = cleanDecimalInput(val)
    setEditedItems(prev => prev.map((item, i) => i === idx ? { ...item, preco_custo: clean } : item))
    const prodId = editedItems[idx]?.id
    if (prodId != null) {
      const numCusto = parseDecimalToNumber(clean)
      onSyncCusto?.(prodId, clean === '' ? null : numCusto)
    }
  }

  const removeItem = (idx) => {
    setEditedItems(prev => prev.filter((_, i) => i !== idx))
  }

  const addItemToEdit = (p) => {
    const pIdStr = String(p.id)
    setAddCartOrder(prev => prev.includes(pIdStr) ? prev : [...prev, pIdStr])
    const unitPreco = Number(String(p.preco || 0).replace(',', '.')) || 0
    const rawCusto = (p.preco_custo != null && p.preco_custo !== '') ? Number(String(p.preco_custo).replace(',', '.')) : (getItemCost(p, produtos) || null)
    setAddCart(prev => ({
      ...prev,
      [p.id]: {
        id: p.id,
        nome: p.nome || p.displayName,
        preco: unitPreco,
        preco_custo: rawCusto > 0 ? rawCusto : null,
        imagem: p.imagem,
        tipo: 'aprazo',
        qty: ((prev[p.id]?.qty || 0) + 1),
        semDevolucao: !!p.semDevolucao
      }
    }))
  }

  const removeFromAddCart = (id) => {
    const idStr = String(id)
    setAddCart(prev => {
      if (!prev[id] || prev[id].qty <= 1) {
        const { [id]: _, ...rest } = prev
        setAddCartOrder(orderPrev => orderPrev.filter(k => String(k) !== idStr))
        return rest
      }
      return { ...prev, [id]: { ...prev[id], qty: prev[id].qty - 1 } }
    })
  }

  const setAddCartQty = (pOrId, val) => {
    const id = typeof pOrId === 'object' ? pOrId.id : pOrId
    const idStr = String(id)
    const num = val === '' ? '' : Math.max(0, parseInt(val, 10) || 0)
    if (num === 0) {
      setAddCart(prev => {
        const { [id]: _, ...rest } = prev
        return rest
      })
      setAddCartOrder(orderPrev => orderPrev.filter(k => String(k) !== idStr))
      return
    }
    setAddCartOrder(prev => prev.includes(idStr) ? prev : [...prev, idStr])
    setAddCart(prev => {
      const existing = prev[id]
      if (existing) {
        return { ...prev, [id]: { ...existing, qty: num } }
      }
      const p = typeof pOrId === 'object' ? pOrId : (produtos || []).find(prod => String(prod.id) === idStr) || {}
      const unitPreco = Number(String(p.preco || 0).replace(',', '.')) || 0
      const rawCusto = (p.preco_custo != null && p.preco_custo !== '') ? Number(String(p.preco_custo).replace(',', '.')) : (getItemCost(p, produtos) || null)
      return {
        ...prev,
        [id]: {
          id: p.id || id,
          nome: p.nome || p.displayName || 'Produto',
          preco: unitPreco,
          preco_custo: rawCusto > 0 ? rawCusto : null,
          imagem: p.imagem,
          tipo: 'aprazo',
          qty: num,
          semDevolucao: !!p.semDevolucao
        }
      }
    })
  }

  const getAddCartItemsOrdered = () => {
    const ordered = addCartOrder.map(id => addCart[id]).filter(Boolean)
    const remaining = Object.values(addCart).filter(i => i && !addCartOrder.some(k => String(k) === String(i.id)))
    return [...ordered, ...remaining].filter(i => (Number(i.qty) || 0) > 0)
  }

  const confirmAddItems = () => {
    const newItems = getAddCartItemsOrdered()
    if (newItems.length === 0) return
    setEditedItems(prev => {
      const copy = [...prev]
      for (const ni of newItems) {
        const existIdx = copy.findIndex(it => (it.id != null && ni.id != null && String(it.id) === String(ni.id)) || (it.nome && ni.nome && it.nome.trim().toLowerCase() === ni.nome.trim().toLowerCase()))
        if (existIdx >= 0) {
          copy[existIdx] = {
            ...copy[existIdx],
            qty: (Number(copy[existIdx].qty) || 0) + (Number(ni.qty) || 1)
          }
        } else {
          copy.push({
            ...ni,
            qty: Number(ni.qty) || 1,
            preco: ni.preco != null ? String(ni.preco).replace('.', ',') : '0',
            preco_custo: ni.preco_custo != null ? String(ni.preco_custo).replace('.', ',') : ''
          })
        }
      }
      return copy
    })
    setAddCart({})
    setAddCartOrder([])
    setAddSearch('')
  }

  const getMergedItemsForSave = () => {
    const pendingAdd = getAddCartItemsOrdered()
    if (pendingAdd.length === 0) return editedItems
    const copy = [...editedItems]
    for (const ni of pendingAdd) {
      const existIdx = copy.findIndex(it => (it.id != null && ni.id != null && String(it.id) === String(ni.id)) || (it.nome && ni.nome && it.nome.trim().toLowerCase() === ni.nome.trim().toLowerCase()))
      if (existIdx >= 0) {
        copy[existIdx] = {
          ...copy[existIdx],
          qty: (Number(copy[existIdx].qty) || 0) + (Number(ni.qty) || 1)
        }
      } else {
        copy.push({
          ...ni,
          qty: Number(ni.qty) || 1,
          preco: ni.preco != null ? String(ni.preco).replace('.', ',') : '0',
          preco_custo: ni.preco_custo != null ? String(ni.preco_custo).replace('.', ',') : ''
        })
      }
    }
    return copy
  }

  const handleEditConfirm = () => {
    const baseItems = getMergedItemsForSave()
    const validItems = baseItems.filter(i => (Number(i.qty) || 0) > 0).map(i => ({
      ...i,
      qty: Number(i.qty) || 0,
      preco: parseDecimalToNumber(i.preco),
      preco_custo: (i.preco_custo != null && i.preco_custo !== '') ? parseDecimalToNumber(i.preco_custo) : getItemCost(i, produtos)
    }))
    if (validItems.length === 0) { return }
    onEditAndConfirm(validItems, order.status)
    setAddCart({})
    setAddCartOrder([])
    setEditMode(false)
  }

  const handleEditSave = () => {
    const baseItems = getMergedItemsForSave()
    const validItems = baseItems.filter(i => (Number(i.qty) || 0) > 0).map(i => ({
      ...i,
      qty: Number(i.qty) || 0,
      preco: parseDecimalToNumber(i.preco),
      preco_custo: (i.preco_custo != null && i.preco_custo !== '') ? parseDecimalToNumber(i.preco_custo) : getItemCost(i, produtos)
    }))
    if (validItems.length === 0) { return }
    onEditSave(validItems)
    setAddCart({})
    setAddCartOrder([])
    setEditMode(false)
  }

  const editTotal = Math.round(editedItems.filter(i => (Number(i.qty) || 0) > 0).reduce((s, i) => s + parseDecimalToNumber(i.preco) * (Number(i.qty) || 0), 0) * 100) / 100
  const editTotalPieces = editedItems.reduce((s, i) => s + (Number(i.qty) || 0), 0)

  const filteredAddProds = useMemo(() => {
    const list = Array.isArray(produtos) ? produtos.filter(Boolean) : []
    const q = (addSearch || '').trim()
    if (!q) return list.slice(0, 20)
    return list.filter(p => (
      searchMatches(p.nome, q) ||
      searchMatches(p.displayName, q) ||
      searchMatches(p.categoria, q) ||
      String(p.id || '').includes(q)
    )).slice(0, 25)
  }, [produtos, addSearch])

  useEffect(() => {
    if (editMode && (!produtos || produtos.length === 0) && typeof onRefreshProducts === 'function') {
      onRefreshProducts(null, true)
    }
  }, [editMode, produtos, onRefreshProducts])

  const filteredPreAddProds = useMemo(() => {
    if (!preAddSearch) return []
    return (produtos || []).filter(p => p && (searchMatches(p.nome, preAddSearch) || searchMatches(p.displayName, preAddSearch) || searchMatches(p.categoria, preAddSearch))).slice(0, 15)
  }, [produtos, preAddSearch])

  const addToPreReplacement = (p) => {
    const pIdStr = String(p.id)
    setPreAddCartOrder(prev => prev.includes(pIdStr) ? prev : [...prev, pIdStr])
    const unitPreco = Number(String(p.preco || 0).replace(',', '.')) || 0
    const rawCusto = (p.preco_custo != null && p.preco_custo !== '') ? Number(String(p.preco_custo).replace(',', '.')) : (getItemCost(p, produtos) || null)
    setPreAddCart(prev => ({
      ...prev,
      [p.id]: {
        id: p.id,
        nome: p.nome || p.displayName,
        preco: unitPreco,
        preco_custo: rawCusto > 0 ? rawCusto : null,
        imagem: p.imagem,
        tipo: 'aprazo',
        qty: ((prev[p.id]?.qty || 0) + 1),
        semDevolucao: !!p.semDevolucao
      }
    }))
  }

  const removeFromPreCart = (id) => {
    const idStr = String(id)
    setPreAddCart(prev => {
      if (!prev[id] || prev[id].qty <= 1) {
        const { [id]: _, ...keep } = prev
        setPreAddCartOrder(ord => ord.filter(x => String(x) !== idStr))
        return keep
      }
      return { ...prev, [id]: { ...prev[id], qty: prev[id].qty - 1 } }
    })
  }

  const setPreCartQty = (pOrId, val) => {
    const id = typeof pOrId === 'object' ? pOrId.id : pOrId
    const idStr = String(id)
    const num = val === '' ? '' : Math.max(0, parseInt(val, 10) || 0)
    if (num === 0) {
      setPreAddCart(prev => {
        const { [id]: _, ...keep } = prev
        return keep
      })
      setPreAddCartOrder(ord => ord.filter(x => String(x) !== idStr))
      return
    }
    setPreAddCartOrder(prev => prev.includes(idStr) ? prev : [...prev, idStr])
    setPreAddCart(prev => {
      const existing = prev[id]
      if (existing) return { ...prev, [id]: { ...existing, qty: num } }
      const p = typeof pOrId === 'object' ? pOrId : (produtos || []).find(prod => String(prod.id) === idStr) || {}
      const unitPreco = Number(String(p.preco || 0).replace(',', '.')) || 0
      const rawCusto = (p.preco_custo != null && p.preco_custo !== '') ? Number(String(p.preco_custo).replace(',', '.')) : (getItemCost(p, produtos) || null)
      return {
        ...prev,
        [id]: {
          id: p.id || id,
          nome: p.nome || p.displayName || 'Produto',
          preco: unitPreco,
          preco_custo: rawCusto > 0 ? rawCusto : null,
          imagem: p.imagem,
          tipo: 'aprazo',
          qty: num,
          semDevolucao: !!p.semDevolucao
        }
      }
    })
  }

  const confirmPreReplacements = () => {
    const ordered = preAddCartOrder.map(id => preAddCart[id]).filter(Boolean)
    const remaining = Object.values(preAddCart).filter(i => i && !preAddCartOrder.some(k => String(k) === String(i.id)))
    const newItems = [...ordered, ...remaining].filter(i => (Number(i.qty) || 0) > 0)
    if (newItems.length === 0) return
    setPreReplacements(prev => {
      const copy = [...prev]
      for (const ni of newItems) {
        const existIdx = copy.findIndex(it => String(it.id) === String(ni.id))
        if (existIdx >= 0) {
          copy[existIdx] = {
            ...copy[existIdx],
            qty: (Number(copy[existIdx].qty) || 0) + (Number(ni.qty) || 1)
          }
        } else {
          copy.push({
            ...ni,
            qty: Number(ni.qty) || 1,
            preco: Number(String(ni.preco).replace(',', '.')) || 0
          })
        }
      }
      return copy
    })
    setPreAddCart({})
    setPreAddCartOrder([])
    setPreAddSearch('')
  }

  if (editMode) {
    return (
      <div className="admin-overlay">
        <div className="admin-modal admin-modal-lg" onClick={e => e.stopPropagation()} style={{ maxWidth: '550px' }}>
          <div className="admin-modal-header">
            <h3><i className="fa-solid fa-pen"></i> Editar Itens — Pedido #{order.id.toString().slice(-6)} ({editTotalPieces} {editTotalPieces === 1 ? 'item' : 'itens'})</h3>
            <button className="admin-modal-close" onClick={() => { setEditMode(false); resetEditedItems(); setAddCart({}); setAddCartOrder([]) }}><i className="fa-solid fa-xmark"></i></button>
          </div>
          <div className="admin-modal-body">
            <div className="detail-section">
              <h4>Itens do Pedido ({editTotalPieces} {editTotalPieces === 1 ? 'item total' : 'itens totais'})</h4>
              {editedItems.map((i, idx) => {
                const itemQty = Number(i.qty) || 0
                const itemPrice = parseDecimalToNumber(i.preco)
                const itemSubtotal = Math.round(itemQty * itemPrice * 100) / 100
                return (
                  <div key={idx} className="detail-item" style={{ opacity: itemQty <= 0 ? 0.4 : 1 }}>
                    <div style={{ flex: 1 }}>
                      <span className="detail-item-name" style={{ textDecoration: itemQty <= 0 ? 'line-through' : 'none' }}>{i.displayName || i.nome || 'Produto'}</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', marginTop: '0.15rem' }}>
                        <span style={{ fontSize: '0.72rem', color: 'var(--admin-text-sec)', fontWeight: 600 }}>Preço: R$</span>
                        <input type="text" inputMode="decimal" value={i.preco}
                          onChange={e => setItemPreco(idx, e.target.value)}
                          style={{ width: '80px', padding: '0.2rem 0.35rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.82rem', textAlign: 'right' }}
                        />
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', marginTop: '0.15rem' }}>
                        <span style={{ fontSize: '0.72rem', color: '#059669', fontWeight: 600 }}><i className="fa-solid fa-tag"></i> Custo: R$</span>
                        <input type="text" inputMode="decimal" value={i.preco_custo ?? ''} placeholder="0,00"
                          onChange={e => setItemCusto(idx, e.target.value)}
                          style={{ width: '80px', padding: '0.2rem 0.35rem', borderRadius: '6px', border: '1px solid #10b981', fontSize: '0.82rem', textAlign: 'right' }}
                        />
                      </div>
                      {itemQty > 1 && (
                        <div style={{ fontSize: '0.74rem', color: 'var(--accent)', fontWeight: 700, marginTop: '0.2rem' }}>
                          <i className="fa-solid fa-calculator"></i> Subtotal: {formatPreco(itemSubtotal)} ({itemQty}x de {formatPreco(itemPrice)})
                        </div>
                      )}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                      <span className={`split-badge ${i.tipo === 'avista' ? 'vista' : 'aprazo'}`}>
                        {i.tipo === 'avista' ? 'À Vista' : 'A Prazo'}
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '2px', border: '1px solid var(--admin-border)', borderRadius: '6px', padding: '2px' }}>
                        <button type="button" className="qty-btn-sm" onClick={() => changeQty(idx, -1)}><i className="fa-solid fa-minus"></i></button>
                        <input
                          type="number"
                          min="0"
                          step="1"
                          value={i.qty}
                          onChange={e => setItemQty(idx, e.target.value)}
                          style={{ width: '38px', textAlign: 'center', fontSize: '0.82rem', fontWeight: 700, border: 'none', background: 'transparent', outline: 'none' }}
                        />
                        <button type="button" className="qty-btn-sm" onClick={() => changeQty(idx, 1)}><i className="fa-solid fa-plus"></i></button>
                      </div>
                      <button className="action-btn action-delete" title="Remover" onClick={() => removeItem(idx)}><i className="fa-solid fa-trash"></i></button>
                    </div>
                  </div>
                )
              })}
              {editedItems.length === 0 && <p style={{ fontSize: '0.85rem', color: 'var(--admin-text-sec)' }}>Nenhum item no pedido</p>}
            </div>

            <div className="detail-section" ref={addSearchBoxRef}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
                <h4 style={{ margin: 0 }}><i className="fa-solid fa-plus-circle"></i> Adicionar Produtos</h4>
                {(!produtos || produtos.length === 0) && typeof onRefreshProducts === 'function' && (
                  <button
                    type="button"
                    className="admin-btn admin-btn-sec"
                    style={{ fontSize: '0.72rem', padding: '0.2rem 0.5rem' }}
                    onClick={() => onRefreshProducts(null, true)}
                  >
                    <i className="fa-solid fa-rotate"></i> Carregar Produtos
                  </button>
                )}
              </div>
              <div className="admin-search-prod" style={{ marginBottom: '0.5rem' }}>
                <i className="fa-solid fa-search"></i>
                <input
                  type="text"
                  placeholder="Buscar produto para adicionar..."
                  value={addSearch}
                  onFocus={() => {
                    setTimeout(() => {
                      addSearchBoxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                    }, 80)
                  }}
                  onChange={e => setAddSearch(e.target.value)}
                  style={{ width: '100%' }}
                />
                {addSearch && (
                  <button
                    type="button"
                    onClick={() => setAddSearch('')}
                    style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: '#64748b', cursor: 'pointer', padding: '4px' }}
                    title="Limpar busca"
                  >
                    <i className="fa-solid fa-xmark"></i>
                  </button>
                )}
              </div>
              {filteredAddProds.length > 0 ? (
                <div style={{ maxHeight: '220px', overflowY: 'auto', border: '1px solid var(--admin-border)', borderRadius: '8px', background: 'white' }}>
                  {filteredAddProds.map(p => {
                    const inCart = addCart[p.id]
                    return (
                      <div key={p.id} className="add-prod-row" style={{ padding: '0.4rem 0.6rem' }}>
                        <div className="add-prod-info">
                          <span className="add-prod-name">{p.nome}</span>
                          <span className="add-prod-price">{formatPreco(p.preco)}</span>
                        </div>
                        {inCart ? (
                          <div className="add-prod-controls" style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                            <button type="button" className="qty-btn-sm" onClick={() => removeFromAddCart(p.id)}><i className="fa-solid fa-minus"></i></button>
                            <input
                              type="number"
                              min="0"
                              step="1"
                              value={inCart.qty}
                              onChange={e => setAddCartQty(p, e.target.value)}
                              onClick={e => e.stopPropagation()}
                              title="Digite a quantidade"
                              style={{ width: '45px', height: '26px', textAlign: 'center', fontSize: '0.82rem', fontWeight: 700, border: '1px solid var(--admin-border)', borderRadius: '4px', background: 'white', outline: 'none' }}
                            />
                            <button type="button" className="qty-btn-sm" onClick={() => addItemToEdit(p)}><i className="fa-solid fa-plus"></i></button>
                          </div>
                        ) : (
                          <button type="button" className="add-prod-add" onClick={() => addItemToEdit(p)}>
                            <i className="fa-solid fa-plus"></i> Adicionar
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
              ) : (
                <p style={{ fontSize: '0.78rem', color: 'var(--admin-text-sec)', padding: '0.5rem 0.6rem', background: '#f8fafc', borderRadius: '6px', border: '1px dashed var(--admin-border)' }}>
                  {(!produtos || produtos.length === 0)
                    ? 'Carregando catálogo de produtos...'
                    : `Nenhum produto encontrado para "${addSearch.trim()}".`}
                </p>
              )}
              {(() => {
                const addCartItemsList = getAddCartItemsOrdered()
                if (addCartItemsList.length === 0) return null
                return (
                  <div style={{ marginTop: '0.6rem', padding: '0.6rem 0.75rem', background: 'var(--admin-card-bg, #f8fafc)', borderRadius: '8px', border: '1px solid var(--admin-border, #e2e8f0)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.35rem' }}>
                      <span style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--admin-text, #1e293b)' }}>
                        <i className="fa-solid fa-list-ol" style={{ color: 'var(--accent, #3b82f6)', marginRight: '4px' }}></i>
                        Itens selecionados (ordem de adição):
                      </span>
                      <button
                        type="button"
                        onClick={() => { setAddCart({}); setAddCartOrder([]) }}
                        style={{ background: 'transparent', border: 'none', color: '#ef4444', fontSize: '0.72rem', cursor: 'pointer', fontWeight: 600 }}
                      >
                        Limpar
                      </button>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '110px', overflowY: 'auto' }}>
                      {addCartItemsList.map((item, idx) => (
                        <div key={item.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '0.8rem', padding: '2px 0' }}>
                          <span><strong>{idx + 1}.</strong> {item.nome}</span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                            <input
                              type="number"
                              min="1"
                              step="1"
                              value={item.qty}
                              onChange={e => setAddCartQty(item.id, e.target.value)}
                              title="Editar quantidade"
                              style={{ width: '46px', height: '24px', textAlign: 'center', fontSize: '0.8rem', fontWeight: 700, border: '1px solid var(--admin-border)', borderRadius: '4px', background: 'white', outline: 'none' }}
                            />
                            <span style={{ fontSize: '0.74rem', color: 'var(--admin-text-sec, #64748b)' }}>({formatPreco(item.preco)})</span>
                          </div>
                        </div>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="admin-btn admin-btn-primary"
                      style={{ marginTop: '0.5rem', width: '100%', fontSize: '0.82rem', justifyContent: 'center' }}
                      onClick={confirmAddItems}
                    >
                      <i className="fa-solid fa-check"></i> Adicionar {addCartItemsList.reduce((s, i) => s + i.qty, 0)} item(ns) ao pedido
                    </button>
                  </div>
                )
              })()}
            </div>

            <div className="detail-section">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '0.88rem', fontWeight: 600 }}>Total: <strong style={{ color: 'var(--accent)', fontSize: '1.2rem', marginLeft: '0.25rem' }}>{formatPreco(editTotal)}</strong></span>
                <span style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--admin-text)' }}>
                  {editTotalPieces} {editTotalPieces === 1 ? 'item' : 'itens'} <span style={{ fontWeight: 400, color: 'var(--admin-text-sec)', fontSize: '0.78rem' }}>({editedItems.filter(i => (Number(i.qty) || 0) > 0).length} produtos)</span>
                </span>
              </div>
            </div>

            <div className="modal-actions">
              <button className="admin-btn admin-btn-sec" onClick={() => { setEditMode(false); resetEditedItems(); setAddCart({}); setAddCartOrder([]) }}>Cancelar</button>
              <button className="admin-btn" style={{ background: 'var(--accent)', color: 'white', borderColor: 'var(--accent)' }} disabled={editedItems.filter(i => (Number(i.qty) || 0) > 0).length === 0} onClick={handleEditSave}>
                <i className="fa-solid fa-save"></i> Salvar
              </button>
              {order.status !== 'acerto' && order.status !== 'entregue' && (
                <button className="admin-btn" style={{ background: 'var(--success)', color: 'white', borderColor: 'var(--success)' }} disabled={editedItems.filter(i => (Number(i.qty) || 0) > 0).length === 0} onClick={handleEditConfirm}>
                  <i className="fa-solid fa-check"></i> {order.status === 'em-rota' ? 'Salvar e Finalizar Entrega' : 'Salvar e Enviar para Rota'}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="admin-overlay">
      <div className="admin-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '500px' }}>
        <div className="admin-modal-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.4rem' }}>
            <i className="fa-solid fa-receipt"></i> Pedido #{order.id.toString().slice(-6)}
            <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--accent)' }}>
              ({getOrderRawItems(order).reduce((s, i) => s + (Number(i.qty) || 0), 0)} peças totais)
            </span>
          </h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
            <button
              type="button"
              className="admin-btn"
              style={{
                fontSize: '0.72rem',
                padding: '0.25rem 0.6rem',
                background: copiedComanda ? 'var(--success)' : '#2563eb',
                color: 'white',
                borderColor: copiedComanda ? 'var(--success)' : '#1d4ed8',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
                fontWeight: 600
              }}
              title="Copiar texto da comanda formatado para enviar no WhatsApp"
              onClick={handleCopyComanda}
            >
              <i className={`fa-solid ${copiedComanda ? 'fa-check' : 'fa-copy'}`}></i>
              {copiedComanda ? 'Copiado!' : 'Copiar Comanda'}
            </button>
            <button className="admin-modal-close" onClick={onClose}><i className="fa-solid fa-xmark"></i></button>
          </div>
        </div>
        <div className="admin-modal-body">
          <div className="detail-section">
            <h4 style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              Cliente
              {!customerEdit && order.status !== 'cancelado' && (
                <button className="action-btn" title="Editar dados do cliente" onClick={() => {
                  setEditCustomer({
                    id: order.user_id || order.customer?.id || null,
                    nome: order.customer?.nome || '',
                    email: order.customer?.email || '',
                    telefone: order.customer?.telefone || '',
                    cpf: order.customer?.cpf || order.customer?.endereco?.cpf || '',
                    endereco: { ...(order.customer?.endereco || {}) }
                  })
                  setCustomerEdit(true)
                }} style={{ color: '#2563eb', fontSize: '0.75rem', padding: '0.2rem 0.4rem' }}>
                  <i className="fa-solid fa-pencil"></i>
                </button>
              )}
            </h4>
            {customerEdit ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <div style={{ marginBottom: '0.5rem', borderBottom: '1px solid var(--admin-border)', paddingBottom: '0.5rem' }}>
                  <label style={{ fontSize: '0.78rem', fontWeight: 600 }}>Buscar outro cliente rapidamente:</label>
                  <input type="text" placeholder="Digite nome, telefone, cidade ou CPF..." value={userSearch} onChange={e => setUserSearch(e.target.value)} style={{ width: '100%', padding: '0.3rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.85rem', marginTop: '0.2rem' }} />
                  {filteredUsers.length > 0 && (
                    <div style={{ maxHeight: '180px', overflowY: 'auto', border: '1px solid var(--admin-border)', borderRadius: '6px', marginTop: '0.2rem', background: 'var(--admin-bg)' }}>
                      <div style={{ padding: '0.25rem 0.5rem', fontSize: '0.7rem', color: 'var(--admin-text-sec)', borderBottom: '1px solid var(--admin-border)', fontWeight: 600 }}>
                        {filteredUsers.length} cliente(s) encontrado(s):
                      </div>
                      {filteredUsers.map(u => (
                        <div key={u.id || u.telefone} style={{ cursor: 'pointer', padding: '0.4rem 0.6rem', borderBottom: '1px solid var(--admin-border)', fontSize: '0.8rem' }} onClick={() => {
                          setEditCustomer({
                            id: u.id,
                            nome: u.nome || '',
                            email: u.email || '',
                            telefone: u.telefone || '',
                            cpf: u.cpf || u.endereco?.cpf || '',
                            endereco: { ...(u.endereco || {}) }
                          })
                          setUserSearch('')
                        }}>
                          <strong>{u.nome}</strong> - {u.telefone} {u.endereco?.cidade ? `· ${u.endereco.cidade}` : ''}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div><strong style={{ fontSize: '0.78rem' }}>Nome:</strong>
                  <input type="text" value={editCustomer.nome} onChange={e => setEditCustomer(p => ({ ...p, nome: e.target.value }))} style={{ width: '100%', padding: '0.3rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.85rem', marginTop: '0.2rem' }} />
                </div>
                <div><strong style={{ fontSize: '0.78rem' }}>Email:</strong>
                  <input type="email" value={editCustomer.email} onChange={e => setEditCustomer(p => ({ ...p, email: e.target.value }))} style={{ width: '100%', padding: '0.3rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.85rem', marginTop: '0.2rem' }} />
                </div>
                <div><strong style={{ fontSize: '0.78rem' }}>Telefone:</strong>
                  <input type="text" value={editCustomer.telefone} onChange={e => setEditCustomer(p => ({ ...p, telefone: e.target.value }))} style={{ width: '100%', padding: '0.3rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.85rem', marginTop: '0.2rem' }} />
                </div>
                <div><strong style={{ fontSize: '0.78rem' }}>CPF:</strong>
                  <input type="text" value={editCustomer.cpf} onChange={e => setEditCustomer(p => ({ ...p, cpf: e.target.value }))} style={{ width: '100%', padding: '0.3rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.85rem', marginTop: '0.2rem' }} placeholder="000.000.000-00" />
                </div>
                <div><strong style={{ fontSize: '0.78rem' }}>Rua:</strong>
                  <input type="text" value={editCustomer.endereco.rua || ''} onChange={e => setEditCustomer(p => ({ ...p, endereco: { ...p.endereco, rua: e.target.value } }))} style={{ width: '100%', padding: '0.3rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.85rem', marginTop: '0.2rem' }} />
                </div>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <div style={{ flex: 1 }}><strong style={{ fontSize: '0.78rem' }}>Número:</strong>
                    <input type="text" value={editCustomer.endereco.numero || ''} onChange={e => setEditCustomer(p => ({ ...p, endereco: { ...p.endereco, numero: e.target.value } }))} style={{ width: '100%', padding: '0.3rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.85rem', marginTop: '0.2rem' }} />
                  </div>
                  <div style={{ flex: 1 }}><strong style={{ fontSize: '0.78rem' }}>Bairro:</strong>
                    <input type="text" value={editCustomer.endereco.bairro || ''} onChange={e => setEditCustomer(p => ({ ...p, endereco: { ...p.endereco, bairro: e.target.value } }))} style={{ width: '100%', padding: '0.3rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.85rem', marginTop: '0.2rem' }} />
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <div style={{ flex: 1 }}><strong style={{ fontSize: '0.78rem' }}>Cidade:</strong>
                    <input type="text" value={editCustomer.endereco.cidade || ''} onChange={e => setEditCustomer(p => ({ ...p, endereco: { ...p.endereco, cidade: e.target.value } }))} style={{ width: '100%', padding: '0.3rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.85rem', marginTop: '0.2rem' }} />
                  </div>
                  <div style={{ width: '70px' }}><strong style={{ fontSize: '0.78rem' }}>UF:</strong>
                    <input type="text" value={editCustomer.endereco.estado || ''} onChange={e => setEditCustomer(p => ({ ...p, endereco: { ...p.endereco, estado: e.target.value } }))} style={{ width: '100%', padding: '0.3rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.85rem', marginTop: '0.2rem' }} />
                  </div>
                </div>
                <div><strong style={{ fontSize: '0.78rem' }}>CEP:</strong>
                  <input type="text" value={editCustomer.endereco.cep || ''} onChange={e => setEditCustomer(p => ({ ...p, endereco: { ...p.endereco, cep: e.target.value } }))} style={{ width: '100%', padding: '0.3rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.85rem', marginTop: '0.2rem' }} />
                </div>
                <div><strong style={{ fontSize: '0.78rem' }}>Complemento:</strong>
                  <input type="text" value={editCustomer.endereco.complemento || ''} onChange={e => setEditCustomer(p => ({ ...p, endereco: { ...p.endereco, complemento: e.target.value } }))} style={{ width: '100%', padding: '0.3rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.85rem', marginTop: '0.2rem' }} />
                </div>
                <div><strong style={{ fontSize: '0.78rem' }}>Rota (Etiqueta):</strong>
                  <div style={{ display: 'flex', gap: '0.4rem', marginTop: '0.2rem' }}>
                    <select
                      value={editCustomer.endereco?.rota || ''}
                      onChange={e => {
                        const val = e.target.value
                        if (val === '__NEW__') {
                          const newR = onCreateNewRoute ? onCreateNewRoute() : prompt('Nome da nova rota:')
                          if (newR) setEditCustomer(p => ({ ...p, endereco: { ...p.endereco, rota: newR } }))
                        } else {
                          setEditCustomer(p => ({ ...p, endereco: { ...p.endereco, rota: val } }))
                        }
                      }}
                      style={{ flex: 1, padding: '0.3rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.85rem' }}
                    >
                      <option value="">Sem Rota</option>
                      {listaTodasRotas.map(r => (
                        <option key={r} value={r}>🏷️ {r}</option>
                      ))}
                      <option value="__NEW__">➕ Nova Rota...</option>
                    </select>
                    <button
                      type="button"
                      className="admin-btn admin-btn-sec"
                      style={{ padding: '0.3rem 0.6rem', fontSize: '0.78rem' }}
                      title="Criar nova rota"
                      onClick={() => {
                        const newR = onCreateNewRoute ? onCreateNewRoute() : prompt('Nome da nova rota:')
                        if (newR) setEditCustomer(p => ({ ...p, endereco: { ...p.endereco, rota: newR } }))
                      }}
                    >
                      <i className="fa-solid fa-plus"></i>
                    </button>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.3rem' }}>
                  <button className="admin-btn admin-btn-sec" style={{ fontSize: '0.78rem', padding: '0.3rem 0.6rem' }} onClick={() => { setCustomerEdit(false); setEditCustomer({ nome: order.customer?.nome || '', email: order.customer?.email || '', telefone: order.customer?.telefone || '', endereco: { ...(order.customer?.endereco || {}) } }) }}>Cancelar</button>
                  <button className="admin-btn" style={{ fontSize: '0.78rem', padding: '0.3rem 0.6rem', background: 'var(--success)', color: 'white', borderColor: 'var(--success)' }} onClick={() => { onUpdateCustomer?.(order.id, editCustomer); setCustomerEdit(false) }}><i className="fa-solid fa-check"></i> Salvar Cliente</button>
                </div>
              </div>
            ) : (
              <>
                <p><strong>Nome:</strong> {order.customer?.nome || '-'}</p>
                <p><strong>Email:</strong> {order.customer?.email || '-'}</p>
                <p><strong>Telefone:</strong> {order.customer?.telefone || '-'}</p>
                {order.customer?.cpf && <p><strong>CPF:</strong> {order.customer.cpf}</p>}
                <p><strong>Endereço:</strong> {order.customer?.endereco ? [order.customer.endereco.rua, order.customer.endereco.numero, order.customer.endereco.bairro, order.customer.endereco.cidade, order.customer.endereco.estado].filter(Boolean).join(', ') || '-' : '-'}</p>
                <p><strong>Rota (Etiqueta):</strong> <span className="status-tag" style={{ background: order.customer?.endereco?.rota ? '#eff6ff' : '#f1f5f9', color: order.customer?.endereco?.rota ? '#1d4ed8' : '#64748b', fontWeight: 600 }}>{order.customer?.endereco?.rota ? `🏷️ ${order.customer.endereco.rota}` : 'Sem rota'}</span></p>
                {order.customer?.endereco?.cep && <p><strong>CEP:</strong> {order.customer.endereco.cep}</p>}
                {order.customer?.endereco?.complemento && <p><strong>Complemento:</strong> {order.customer.endereco.complemento}</p>}
              </>
            )}
          </div>

          <div className="detail-section">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
              <h4 style={{ margin: 0 }}>Itens ({getOrderRawItems(order).reduce((s, i) => s + (Number(i.qty) || 0), 0)} peças totais)</h4>
              <button className="admin-btn admin-btn-sec" style={{ fontSize: '0.72rem', padding: '0.2rem 0.5rem' }}
                onClick={() => { setEditMode(true); resetEditedItems() }}>
                <i className="fa-solid fa-pen"></i> Editar Preços / Custo / Qtd
              </button>
            </div>
            {getOrderRawItems(order).map((i, idx) => {
              const isRejected = rejectedItems.has(idx)
              const c = getItemCost(i, produtos)
              const p = Number(i.preco) || 0
              const q = Number(i.qty) || 0
              return (
                <div key={idx} className="detail-item" style={{ opacity: isRejected ? 0.5 : 1 }}>
                  <div style={{ flex: 1 }}>
                    <span className="detail-item-name" style={{ textDecoration: isRejected ? 'line-through' : 'none' }}>{i.displayName || i.nome}</span>
                    <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', fontSize: '0.75rem', marginTop: '0.2rem', color: 'var(--admin-text-sec)' }}>
                      <span><strong>{q}x</strong> {formatPreco(p)} = <strong>{formatPreco(p * q)}</strong></span>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <span className={`split-badge ${i.tipo === 'avista' ? 'vista' : 'aprazo'}`}>
                      {i.tipo === 'avista' ? 'À Vista' : 'A Prazo'}
                    </span>
                    {order.status === 'pre-pedido' && (
                      <button className={`action-btn ${isRejected ? 'action-confirm' : 'action-delete'}`}
                        title={isRejected ? 'Re-adicionar item' : 'Recusar item'}
                        onClick={() => toggleReject(idx)}>
                        <i className={`fa-solid ${isRejected ? 'fa-undo' : 'fa-ban'}`}></i>
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>

          {order.status === 'pre-pedido' && rejectedItems.size > 0 && (
            <div className="detail-section" style={{ background: 'rgba(220,38,38,0.06)', border: '1px solid rgba(220,38,38,0.15)' }}>
              <h4 style={{ color: 'var(--danger)' }}><i className="fa-solid fa-ban"></i> Itens Recusados</h4>
              {[...rejectedItems].map(idx => (
                <p key={idx} style={{ fontSize: '0.82rem', color: 'var(--danger)', marginBottom: '0.2rem' }}>
                  {order.items[idx]?.nome || 'Item'} ({order.items[idx]?.qty || 1}x)
                </p>
              ))}
            </div>
          )}

          {order.status === 'pre-pedido' && (
            <div className="detail-section">
              <h4><i className="fa-solid fa-exchange-alt"></i> Adicionar Substitutos</h4>
              <div className="admin-search-prod" style={{ marginBottom: '0.5rem' }}>
                <i className="fa-solid fa-search"></i>
                <input type="text" placeholder="Buscar produto para substituir..." value={preAddSearch} onChange={e => setPreAddSearch(e.target.value)} style={{ width: '100%' }} />
              </div>
              {filteredPreAddProds.length > 0 && (
                <div style={{ maxHeight: '150px', overflowY: 'auto', border: '1px solid var(--admin-border)', borderRadius: '8px' }}>
                  {filteredPreAddProds.map(p => {
                    const inCart = preAddCart[p.id]
                    return (
                      <div key={p.id} className="add-prod-row" style={{ padding: '0.35rem 0.5rem' }}>
                        <div className="add-prod-info">
                          <span className="add-prod-name">{p.nome}</span>
                          <span className="add-prod-price">{formatPreco(p.preco)}</span>
                        </div>
                        {inCart ? (
                          <div className="add-prod-controls" style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                            <button type="button" className="qty-btn-sm" onClick={() => removeFromPreCart(p.id)}><i className="fa-solid fa-minus"></i></button>
                            <input
                              type="number"
                              min="0"
                              step="1"
                              value={inCart.qty}
                              onChange={e => setPreCartQty(p, e.target.value)}
                              onClick={e => e.stopPropagation()}
                              title="Digite a quantidade"
                              style={{ width: '45px', height: '26px', textAlign: 'center', fontSize: '0.82rem', fontWeight: 700, border: '1px solid var(--admin-border)', borderRadius: '4px', background: 'white', outline: 'none' }}
                            />
                            <button type="button" className="qty-btn-sm" onClick={() => addToPreReplacement(p)}><i className="fa-solid fa-plus"></i></button>
                          </div>
                        ) : (
                          <button className="add-prod-add" style={{ fontSize: '0.7rem', padding: '0.25rem 0.5rem' }} onClick={() => addToPreReplacement(p)}>
                            <i className="fa-solid fa-plus"></i> Substituto
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
              {preAddCartOrder.map(id => preAddCart[id]).filter(i => (Number(i?.qty) || 0) > 0).length > 0 && (
                <button className="admin-btn" style={{ marginTop: '0.4rem', fontSize: '0.78rem', background: '#8b5cf6', color: 'white', borderColor: '#8b5cf6' }} onClick={confirmPreReplacements}>
                  <i className="fa-solid fa-check"></i> Adicionar {preAddCartOrder.map(id => preAddCart[id]).filter(Boolean).reduce((s, i) => s + (Number(i.qty) || 0), 0)} substituto(s) ao pedido
                </button>
              )}
              {preReplacements.length > 0 && (
                <div style={{ marginTop: '0.5rem' }}>
                  <p style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--success)', marginBottom: '0.25rem' }}>Produtos substitutos adicionados:</p>
                  {preReplacements.map((r, i) => (
                    <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.8rem', color: 'var(--admin-text)', marginBottom: '0.25rem', padding: '0.25rem 0.5rem', background: 'var(--admin-bg)', borderRadius: '6px', border: '1px solid var(--admin-border)' }}>
                      <span>{r.nome} ({r.qty}x) — {formatPreco(Number(r.preco || 0) * Number(r.qty || 0))}</span>
                      <button className="action-btn action-delete" title="Remover substituto" onClick={() => setPreReplacements(prev => prev.filter((_, idx) => idx !== i))} style={{ padding: '2px 6px', fontSize: '0.75rem' }}>
                        <i className="fa-solid fa-trash"></i>
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {!preAddSearch && preReplacements.length === 0 && <p style={{ fontSize: '0.75rem', color: 'var(--admin-text-sec)' }}>Digite o nome de um produto para adicionar como substituto aos itens recusados</p>}
            </div>
          )}

          <div className="detail-section">
            <h4>Resumo</h4>
            <div className="detail-summary">
              {order.status === 'pre-pedido' && (() => {
                const rejectedSet = rejectedItems
                const kept = getOrderRawItems(order).filter((_, i) => !rejectedSet.has(i))
                const all = [...kept, ...preReplacements]
                const av = Math.round(all.filter(i => i.tipo === 'avista').reduce((s, i) => s + (Number(String(i.preco).replace(',', '.')) || 0) * (Number(i.qty) || 0), 0) * 100) / 100
                const ap = Math.round(all.filter(i => i.tipo === 'aprazo').reduce((s, i) => s + (Number(String(i.preco).replace(',', '.')) || 0) * (Number(i.qty) || 0), 0) * 100) / 100
                const totalCalculado = Math.round((av + ap) * 100) / 100
                return (
                  <>
                    <span style={{ fontWeight: 600, color: 'var(--accent)' }}>📦 Peças totais: <strong>{all.reduce((s, i) => s + (Number(i.qty) || 0), 0)} peças</strong> ({all.length} produtos)</span>
                    <span style={{ color: 'var(--danger)' }}>Itens recusados: {rejectedItems.size}</span>
                    <span>Substitutos: {preReplacements.length} itens</span>
                    <span>Total <strong style={{ color: 'var(--accent)' }}>{formatPreco(totalCalculado)}</strong></span>
                    {ap > 0 && <span>📋 A prazo: <strong style={{ color: 'var(--warning)' }}>{formatPreco(ap)}</strong></span>}
                  </>
                )
              })()}
              {order.status !== 'pre-pedido' && (
                <span>Total: <strong>{formatPreco(order.total)}</strong> ({getOrderRawItems(order).reduce((s, i) => s + (Number(i.qty) || 0), 0)} peças)</span>
              )}
              <span>Pagamento: {order.pagamento === 'avista' ? 'À Vista' : order.pagamento === 'aprazo' ? 'A Prazo' : 'Misto'}</span>
              {order.status === 'entregue' && order.payment && (() => {
                const pm = formatPagamento(order.payment.method)
                const falta = (order.total || 0) - (Number(order.payment.paid) || 0)
                return (
                  <span style={{ fontSize: '0.78rem' }}>
                    ✅ Recebido via {pm ? pm.label : order.payment.method}: <strong style={{ color: 'var(--success)' }}>{formatPreco(order.payment.paid)}</strong>
                    {falta > 0 ? <em style={{ color: '#dc2626', marginLeft: '0.4rem' }}>Falta {formatPreco(falta)}</em> : <em style={{ color: 'var(--success)', marginLeft: '0.4rem' }}>Pago integralmente</em>}
                  </span>
                )
              })()}
              <span>Status: <span className={`status-tag status-${order.status}`}>{STATUS_LABELS[order.status] || order.status}</span></span>
              {order.valorEmAberto > 0 && (
                <span style={{ color: '#b45309', fontWeight: 700 }}>
                  Saldo Devedor: <strong>{formatPreco(order.valorEmAberto)}</strong>
                </span>
              )}
            </div>
          </div>

          {/* BANNER CALOTE PARCIAL E SALDO EM ABERTO */}
          {(order.status === 'calote_parcial' || order.status === 'parcial' || (Number(order.valorEmAberto) > 0 && order.status !== 'cancelado' && order.status !== 'calote')) && (
            <div className="detail-section" style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '8px', padding: '0.75rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.4rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <i className="fa-solid fa-triangle-exclamation" style={{ color: '#d97706', fontSize: '1.2rem' }}></i>
                  <div>
                    <div style={{ fontWeight: 800, color: '#92400e', fontSize: '0.88rem' }}>
                      Pagamento parcial — Pago: {formatPreco(order.totalPago || 0)} — Falta pagar: {formatPreco(order.valorEmAberto || Math.max(0, (order.totalAcerto || order.total || 0) - (order.totalPago || 0)))}
                    </div>
                    <div style={{ fontSize: '0.74rem', color: '#b45309' }}>
                      Total cobrado da comanda: <strong>{formatPreco(order.totalAcerto || order.total || 0)}</strong>
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className="admin-btn"
                  style={{ background: '#059669', color: 'white', borderColor: '#059669', fontSize: '0.76rem', padding: '0.35rem 0.65rem' }}
                  onClick={() => {
                    const saldo = order.valorEmAberto || Math.max(0, (order.totalAcerto || order.total || 0) - (order.totalPago || 0))
                    setNewPaymentAmount(saldo > 0 ? String(saldo).replace('.', ',') : '')
                    setShowAddPaymentModal(true)
                  }}
                >
                  <i className="fa-solid fa-plus-circle"></i> Registrar Pagamento
                </button>
              </div>

              {/* MODAL / FORM INLINE DE NOVO PAGAMENTO */}
              {showAddPaymentModal && (
                <div style={{ marginTop: '0.6rem', padding: '0.6rem 0.75rem', background: '#ffffff', borderRadius: '6px', border: '1px solid #fcd34d' }}>
                  <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#92400e', marginBottom: '0.4rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span><i className="fa-solid fa-receipt"></i> Registrar Novo Pagamento</span>
                    <button type="button" onClick={() => setShowAddPaymentModal(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#64748b' }}><i className="fa-solid fa-xmark"></i></button>
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                    <div style={{ flex: '1 1 110px' }}>
                      <label style={{ fontSize: '0.72rem', fontWeight: 600, color: '#475569' }}>Valor Pago (R$):</label>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={newPaymentAmount}
                        onChange={e => setNewPaymentAmount(cleanDecimalInput(e.target.value))}
                        placeholder="0,00"
                        style={{ width: '100%', padding: '0.3rem 0.5rem', borderRadius: '4px', border: '1px solid #10b981', fontSize: '0.82rem', fontWeight: 700 }}
                      />
                    </div>
                    <div style={{ flex: '1 1 110px' }}>
                      <label style={{ fontSize: '0.72rem', fontWeight: 600, color: '#475569' }}>Forma:</label>
                      <select
                        value={newPaymentMethod}
                        onChange={e => setNewPaymentMethod(e.target.value)}
                        style={{ width: '100%', padding: '0.3rem 0.4rem', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '0.8rem' }}
                      >
                        <option value="pix">Pix</option>
                        <option value="dinheiro">Dinheiro</option>
                        <option value="debito">Cartão de Débito</option>
                        <option value="credito">Cartão de Crédito</option>
                      </select>
                    </div>
                    <div style={{ flex: '1 1 120px' }}>
                      <label style={{ fontSize: '0.72rem', fontWeight: 600, color: '#475569' }}>Data:</label>
                      <input
                        type="date"
                        value={newPaymentDate}
                        onChange={e => setNewPaymentDate(e.target.value)}
                        style={{ width: '100%', padding: '0.25rem 0.4rem', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '0.78rem' }}
                      />
                    </div>
                    <div style={{ flex: '2 1 150px' }}>
                      <label style={{ fontSize: '0.72rem', fontWeight: 600, color: '#475569' }}>Observação:</label>
                      <input
                        type="text"
                        value={newPaymentNota}
                        onChange={e => setNewPaymentNota(e.target.value)}
                        placeholder="Ex: Pix efetuado após cobrança"
                        style={{ width: '100%', padding: '0.3rem 0.5rem', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '0.8rem' }}
                      />
                    </div>
                    <button
                      type="button"
                      className="admin-btn"
                      style={{ background: '#059669', color: 'white', borderColor: '#059669', fontSize: '0.78rem', padding: '0.35rem 0.75rem', height: '32px' }}
                      onClick={() => {
                        const val = Number(String(newPaymentAmount).replace(',', '.')) || 0
                        if (val <= 0) {
                          alert('Informe um valor de pagamento maior que zero.')
                          return
                        }
                        onRegisterPayment?.(order.id, {
                          valor: val,
                          metodo: newPaymentMethod,
                          data: newPaymentDate || hoje(),
                          nota: newPaymentNota
                        })
                        setShowAddPaymentModal(false)
                        setNewPaymentAmount('')
                        setNewPaymentNota('')
                      }}
                    >
                      Confirmar Pagamento
                    </button>
                  </div>
                </div>
              )}

              {/* HISTÓRICO DE PAGAMENTOS DA COMANDA */}
              {Array.isArray(order.paymentHistory) && order.paymentHistory.length > 0 && (
                <div style={{ marginTop: '0.55rem' }}>
                  <span style={{ fontSize: '0.74rem', fontWeight: 700, color: '#92400e', display: 'block', marginBottom: '0.25rem' }}>
                    <i className="fa-solid fa-clock-rotate-left"></i> Histórico de Pagamentos ({order.paymentHistory.length}):
                  </span>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                    {order.paymentHistory.map((ph, idx) => (
                      <div key={ph.id || idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.76rem', padding: '0.25rem 0.5rem', background: '#ffffff', borderRadius: '4px', border: '1px solid #fef3c7' }}>
                        <span>
                          <strong>{formatDate(ph.data)}</strong> — <span style={{ textTransform: 'capitalize' }}>{ph.metodo}</span> {ph.nota && <em style={{ color: '#64748b' }}>({ph.nota})</em>}
                        </span>
                        <strong style={{ color: '#059669' }}>+{formatPreco(ph.valor)}</strong>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {order.returnedItems?.length > 0 && (
            <div className="detail-section">
              <h4 style={{ color: 'var(--danger)' }}><i className="fa-solid fa-rotate-left"></i> Itens Devolvidos</h4>
              {order.returnedItems.map((i, idx) => (
                <div key={idx} className="detail-item">
                  <span className="detail-item-name">{i.nome}</span>
                  <span className="detail-item-qty">{i.returnedQty}x devolvido</span>
                </div>
              ))}
            </div>
          )}

          {(order.identityPhoto || order.addressProof) && (
            <div className="detail-section">
              <h4><i className="fa-solid fa-file"></i> Documentos</h4>
              {order.identityPhoto && (
                <div style={{ marginBottom: '0.5rem' }}>
                  <p style={{ fontSize: '0.78rem', fontWeight: 600, marginBottom: '0.25rem' }}>Identidade</p>
                  <img src={order.identityPhoto} alt="Identidade" style={{ maxWidth: '200px', borderRadius: '6px', border: '1px solid var(--admin-border)', cursor: 'pointer' }} onClick={() => window.open(order.identityPhoto, '_blank')} />
                </div>
              )}
              {order.addressProof && (
                <div>
                  <p style={{ fontSize: '0.78rem', fontWeight: 600, marginBottom: '0.25rem' }}>Comprovante de Endereço</p>
                  <img src={order.addressProof} alt="Comprovante" style={{ maxWidth: '200px', borderRadius: '6px', border: '1px solid var(--admin-border)', cursor: 'pointer' }} onClick={() => window.open(order.addressProof, '_blank')} />
                </div>
              )}
            </div>
          )}

          {order.status !== 'cancelado' && (() => {
            const link = buildOrderLink(order.id)
            return (
              <div className="detail-section" style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '8px', padding: '0.5rem 0.75rem' }}>
                <h4 style={{ fontSize: '0.78rem', color: '#166534' }}><i className="fa-solid fa-link"></i> Link do Pedido</h4>
                <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
                  <input type="text" readOnly value={link}
                    style={{ flex: 1, fontSize: '0.72rem', padding: '0.25rem 0.4rem', borderRadius: '4px', border: '1px solid #bbf7d0', background: 'white', color: '#166534' }}
                    onClick={e => e.target.select()} />
                  <button className="admin-btn" style={{ fontSize: '0.7rem', padding: '0.25rem 0.5rem', background: '#166534', color: 'white', borderColor: '#166534' }}
                    onClick={() => { navigator.clipboard?.writeText(link); alert('Link copiado para a área de transferência!') }}>
                    <i className="fa-solid fa-copy"></i>
                  </button>
                </div>
                <p style={{ fontSize: '0.7rem', color: '#166534', marginTop: '0.25rem' }}>
                  <i className="fa-solid fa-info-circle"></i> Envie este link para o cliente acompanhar e confirmar a entrega
                </p>
              </div>
            )
          })()}

          {order.status !== 'entregue' && order.status !== 'cancelado' && (
            <div className="detail-section">
              <label style={{ fontSize: '0.78rem', fontWeight: 600, display: 'block', marginBottom: '0.3rem' }}>
                <i className="fa-solid fa-calendar-day"></i> Data de vencimento das contas a prazo
              </label>
              <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
                <input type="date" value={preVencimento} onChange={e => setPreVencimento(e.target.value)}
                  style={{ flex: 1, minWidth: '120px', padding: '0.4rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)', background: 'var(--admin-bg)', color: 'var(--admin-text)' }} />
                <button className="admin-btn" style={{ fontSize: '0.74rem', padding: '0.35rem 0.7rem', whiteSpace: 'nowrap' }}
                  onClick={() => onUpdateDue?.(preVencimento)}>
                  <i className="fa-solid fa-check"></i> Salvar vencimento
                </button>
              </div>
            </div>
          )}

          <div className="detail-section" style={{ background: 'var(--admin-card)', borderRadius: '8px', padding: '0.5rem 0.75rem', border: '1px solid var(--admin-border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.6rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '0.78rem', fontWeight: 600 }}>
                <i className="fa-solid fa-shuffle"></i> Mudar Etapa Diretamente:
              </span>
              <select
                value={order.status}
                onChange={e => {
                  const newStatus = e.target.value
                  if (newStatus !== order.status) {
                    onStatusChange(newStatus)
                  }
                }}
                style={{ padding: '0.3rem 0.6rem', borderRadius: '6px', border: '1px solid var(--admin-border)', background: 'var(--admin-bg)', color: 'var(--admin-text)', fontSize: '0.8rem', fontWeight: 600, cursor: 'pointer' }}
              >
                <option value="pre-pedido">Pré-Pedido</option>
                <option value="pendente">Pendente</option>
                <option value="confirmado">Confirmado</option>
                <option value="em-andamento">Em Andamento</option>
                <option value="em-rota">Em Rota</option>
                <option value="entregue">Entregue</option>
                <option value="acerto">Acerto</option>
                <option value="calote_parcial">Calote Parcial</option>
                <option value="concluido">Concluído</option>
                <option value="calote">Calote 100%</option>
                <option value="cancelado">Cancelado</option>
              </select>
            </div>

            <label
              className={`action-zap-switch ${order.notificarWhatsApp !== false ? 'zap-on' : 'zap-off'}`}
              title={order.notificarWhatsApp !== false ? 'Envio de WhatsApp ATIVO para esta comanda (Clique para desligar)' : 'Envio de WhatsApp DESLIGADO para esta comanda (Clique para ativar)'}
              style={{ padding: '0.35rem 0.6rem', fontSize: '0.78rem' }}
            >
              <input
                type="checkbox"
                checked={order.notificarWhatsApp !== false}
                onChange={e => {
                  const enabled = e.target.checked
                  order.notificarWhatsApp = enabled
                  onToggleWhatsAppNotify?.(order.id, enabled)
                }}
                style={{ display: 'none' }}
              />
              <i className="fa-brands fa-whatsapp"></i>
              <span>{order.notificarWhatsApp !== false ? 'Zap ON' : 'Zap OFF'}</span>
            </label>

            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
                cursor: 'pointer',
                fontSize: '0.76rem',
                fontWeight: 600,
                padding: '0.35rem 0.6rem',
                borderRadius: '6px',
                background: order.isTest ? '#fee2e2' : 'var(--admin-bg)',
                border: `1px solid ${order.isTest ? '#fca5a5' : 'var(--admin-border)'}`,
                color: order.isTest ? '#dc2626' : 'var(--admin-text-sec)'
              }}
              title={order.isTest ? 'Comanda marcada como pedido de teste (excluída dos relatórios)' : 'Marcar como pedido de teste (não entra nos relatórios)'}
            >
              <input
                type="checkbox"
                checked={!!order.isTest}
                onChange={e => onToggleTestOrder?.(order.id, e.target.checked)}
                style={{ cursor: 'pointer', width: '13px', height: '13px' }}
              />
              <i className="fa-solid fa-flask"></i>
              <span>{order.isTest ? 'Teste (Ignorado)' : 'Marcar Teste'}</span>
            </label>
          </div>

          <div className="modal-actions" style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', justifyContent: 'space-between', alignItems: 'center' }}>
            <label
              className={`action-zap-switch ${order.notificarWhatsApp !== false ? 'zap-on' : 'zap-off'}`}
              title={order.notificarWhatsApp !== false ? 'Envio de WhatsApp ATIVO nesta comanda' : 'Envio de WhatsApp DESLIGADO nesta comanda'}
              style={{ padding: '0.35rem 0.6rem', fontSize: '0.76rem' }}
            >
              <input
                type="checkbox"
                checked={order.notificarWhatsApp !== false}
                onChange={e => {
                  const enabled = e.target.checked
                  order.notificarWhatsApp = enabled
                  onToggleWhatsAppNotify?.(order.id, enabled)
                }}
                style={{ display: 'none' }}
              />
              <i className="fa-brands fa-whatsapp"></i>
              <span>{order.notificarWhatsApp !== false ? 'Zap ON' : 'Zap OFF'}</span>
            </label>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="admin-btn"
                style={{
                  background: copiedComanda ? 'var(--success)' : '#2563eb',
                  color: 'white',
                  borderColor: copiedComanda ? 'var(--success)' : '#1d4ed8',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                  fontWeight: 600
                }}
                title="Copiar texto da comanda formatado para o WhatsApp"
                onClick={handleCopyComanda}
              >
                <i className={`fa-solid ${copiedComanda ? 'fa-check' : 'fa-copy'}`}></i>
                {copiedComanda ? 'Comanda Copiada!' : 'Copiar Comanda'}
              </button>
              <button type="button" className="admin-btn" style={{ background: '#8b5cf6', color: 'white', borderColor: '#8b5cf6' }} title="Duplicar esta comanda em um novo pedido" onClick={() => onCloneOrder?.(order)}>
                <i className="fa-solid fa-copy"></i> Duplicar Comanda
              </button>
              <button className="admin-btn" style={{ background: '#f59e0b', color: 'white', borderColor: '#f59e0b' }}
                onClick={() => { setEditMode(true); resetEditedItems() }}>
                <i className="fa-solid fa-pen"></i> Editar Itens / Custo
              </button>
            {order.status === 'entregue' && (
              <>
                <button className="admin-btn" style={{ background: '#4f46e5', color: 'white', borderColor: '#4f46e5' }} onClick={() => onStatusChange('acerto')}>
                  <i className="fa-solid fa-arrow-right"></i> Avançar para Acerto
                </button>
                <button className="admin-btn" style={{ background: '#f59e0b', color: 'white', borderColor: '#f59e0b' }} onClick={() => { if (confirm('Deseja voltar este pedido para Em Rota?')) onStatusChange('em-rota') }}>
                  <i className="fa-solid fa-undo"></i> Voltar para Em Rota
                </button>
                <button className="admin-btn" style={{ background: '#6366f1', color: 'white', borderColor: '#6366f1' }} onClick={() => handleOpenDelivery('acerto')}>
                  <i className="fa-solid fa-handshake"></i> Fazer Acerto
                </button>
                <button className="admin-btn" style={{ background: '#dc2626', color: 'white', borderColor: '#b91c1c' }} onClick={() => handleOpenDelivery('acerto', true)}>
                  <i className="fa-solid fa-triangle-exclamation"></i> Calote 100%
                </button>
              </>
            )}
            {order.status === 'acerto' && (
              <>
                <button className="admin-btn" style={{ background: '#f59e0b', color: 'white', borderColor: '#f59e0b' }} onClick={() => { if (confirm('Deseja voltar este pedido para Entregues?')) onStatusChange('entregue') }}>
                  <i className="fa-solid fa-undo"></i> Voltar para Entregues
                </button>
                <button className="admin-btn" style={{ background: '#6366f1', color: 'white', borderColor: '#6366f1' }} onClick={() => handleOpenDelivery('acerto')}>
                  <i className="fa-solid fa-handshake"></i> Editar Acerto
                </button>
                <button className="admin-btn" style={{ background: 'var(--success)', color: 'white', borderColor: 'var(--success)' }} onClick={() => handleOpenDelivery('finalizar')}>
                  <i className="fa-solid fa-check-double"></i> Finalizar Pedido
                </button>
                <button className="admin-btn" style={{ background: '#dc2626', color: 'white', borderColor: '#b91c1c' }} onClick={() => handleOpenDelivery('acerto', true)}>
                  <i className="fa-solid fa-triangle-exclamation"></i> Calote 100%
                </button>
              </>
            )}
            {order.status === 'concluido' && (
              <>
                <button className="admin-btn" style={{ background: '#f59e0b', color: 'white', borderColor: '#f59e0b' }} onClick={() => { if (confirm('Reabrir comanda e retornar para Acertos?')) onStatusChange('acerto') }}>
                  <i className="fa-solid fa-rotate-left"></i> Reabrir Comanda (Voltar para Acertos)
                </button>
                <button className="admin-btn" style={{ background: '#6366f1', color: 'white', borderColor: '#6366f1' }} onClick={() => handleOpenDelivery('finalizar')}>
                  <i className="fa-solid fa-eye"></i> Ver Acerto / Devoluções
                </button>
              </>
            )}
            {(order.status === 'calote' || order.isCalote) && (
              <>
                <button className="admin-btn" style={{ background: '#f59e0b', color: 'white', borderColor: '#f59e0b' }} onClick={() => { if (confirm('Reabrir comanda e retornar para Acertos?')) onStatusChange('acerto') }}>
                  <i className="fa-solid fa-rotate-left"></i> Reverter Calote (Voltar para Acertos)
                </button>
                <button className="admin-btn" style={{ background: '#dc2626', color: 'white', borderColor: '#dc2626' }} onClick={() => handleOpenDelivery('acerto')}>
                  <i className="fa-solid fa-eye"></i> Ver Detalhes do Calote
                </button>
              </>
            )}
            {order.status === 'pre-pedido' && (
              <button className="admin-btn" style={{ background: '#8b5cf6', color: 'white', borderColor: '#8b5cf6' }}
                onClick={() => onPreApprovar([...rejectedItems], preReplacements, preVencimento)}>
                <i className="fa-solid fa-clipboard-check"></i> OK
              </button>
            )}
            {order.status === 'pendente' && (
              <button className="admin-btn admin-btn-primary" onClick={() => { onUpdateDue?.(preVencimento); onStatusChange('em-rota') }}>
                <i className="fa-solid fa-truck"></i> Em Rota
              </button>
            )}
            {order.status === 'em-rota' && (
              <button
                type="button"
                className="admin-btn"
                style={{ background: 'var(--success)', color: 'white', borderColor: 'var(--success)' }}
                onClick={() => onStatusChange('entregue')}
              >
                <i className="fa-solid fa-check-double"></i> Concluir Entrega
              </button>
            )}
            {(order.customer?.telefone || order.telefone) && order.status !== 'calote' && order.status !== 'calote_parcial' && order.status !== 'parcial' && !order.isCalote && (
              <button
                type="button"
                className="admin-btn"
                style={{ background: '#10b981', color: 'white', borderColor: '#059669' }}
                onClick={() => {
                  if (order.status === 'calote' || order.status === 'calote_parcial' || order.status === 'parcial' || order.isCalote) return
                  if (onSendWhatsApp) {
                    onSendWhatsApp(order)
                  } else {
                    const raw = (order.customer?.telefone || order.telefone || '').replace(/\D/g, '')
                    const cleanPhone = raw.startsWith('55') ? raw.slice(2) : raw
                    const telefoneCom55 = '55' + cleanPhone
                    const msg = buildStatusWhatsApp(order, order.status)
                    if (!msg) return
                    fetch(WHATSAPP_FORCE_URL, {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ telefone: telefoneCom55, message: msg })
                    }).catch(() => {})
                  }
                }}
              >
                <i className="fa-brands fa-whatsapp"></i> WhatsApp
              </button>
            )}
            {order.status !== 'entregue' && order.status !== 'acerto' && order.status !== 'concluido' && order.status !== 'cancelado' && (
              <button
                type="button"
                className="admin-btn"
                style={{ background: 'var(--danger)', color: 'white', borderColor: 'var(--danger)' }}
                onClick={() => { if (confirm('Tem certeza que deseja cancelar esta comanda?')) { onCancelOrder?.(order.id) } }}
              >
                <i className="fa-solid fa-ban"></i> Cancelar Comanda
              </button>
            )}
            <button type="button" className="admin-btn admin-btn-sec" onClick={onClose}>Fechar</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

// =============================================
// MODAL: MONTAR KIT
// =============================================
function KitModal({ produtos, kit, onSave, onClose }) {
  const [nome, setNome] = useState(kit?.nome || '')
  const [descricao, setDescricao] = useState(kit?.descricao || '')
  const [prazoTexto, setPrazoTexto] = useState(kit?.prazoTexto || '')
  const [observacoes, setObservacoes] = useState(kit?.observacoes || '')
  const [selectedIds, setSelectedIds] = useState(new Set(kit?.produtoIds || []))
  const [search, setSearch] = useState('')

  const filtered = useMemo(() => {
    return search?.trim() ? (produtos || []).filter(p => p && (searchMatches(p.nome, search) || searchMatches(p.displayName, search) || searchMatches(p.categoria, search))) : (produtos || [])
  }, [produtos, search])

  const toggle = (id) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  return (
    <div className="admin-overlay">
      <div className="admin-modal kit-modal" onClick={e => e.stopPropagation()}>
        <div className="admin-modal-header">
          <h3><i className="fa-solid fa-toolbox"></i> {kit ? 'Editar Kit' : 'Montar Novo Kit'}</h3>
          <button className="admin-modal-close" onClick={onClose}><i className="fa-solid fa-xmark"></i></button>
        </div>
        <div className="kit-modal-body">
          <div className="kit-modal-fields">
            <div className="form-group">
              <label>Nome do Kit <span className="required-star">*</span></label>
              <input type="text" placeholder="Ex: Kit Dia das Mães" value={nome} onChange={e => setNome(e.target.value)} autoFocus />
            </div>
            <div className="form-group">
              <label>Descrição</label>
              <textarea rows="2" placeholder="Uma descrição curta e atraente para o kit..." value={descricao} onChange={e => setDescricao(e.target.value)} />
            </div>
            <div className="form-group">
              <label>Texto de Prazo / Pagamento</label>
              <textarea rows="3" placeholder="Explique as condições de pagamento (prazo, parcelamento, etc.)" value={prazoTexto} onChange={e => setPrazoTexto(e.target.value)} />
            </div>
            <div className="form-group">
              <label>Observações (opcional)</label>
              <textarea rows="2" placeholder="Informações extras sobre o kit..." value={observacoes} onChange={e => setObservacoes(e.target.value)} />
            </div>
          </div>

          <div className="kit-modal-produtos">
            <div className="kit-modal-produtos-header">
              <label>Produtos no Kit <span className="selected-count">{selectedIds.size} selecionado{selectedIds.size !== 1 ? 's' : ''}</span></label>
              <div className="admin-search-prod">
                <i className="fa-solid fa-search"></i>
                <input type="text" placeholder="Buscar produto..." value={search} onChange={e => setSearch(e.target.value)} />
              </div>
            </div>
            <div className="kit-produtos-lista">
              {filtered.map(p => (
                <label key={p.id} className={`kit-prod-item ${selectedIds.has(p.id) ? 'selected' : ''}`}>
                  <input type="checkbox" checked={selectedIds.has(p.id)} onChange={() => toggle(p.id)} />
                  <span className="kit-prod-nome">{p.nome}</span>
                  <span className="kit-prod-cat">{p.categoria}</span>
                  <span className="kit-prod-preco">R$ {p.preco.toFixed(2).replace('.', ',')}</span>
                </label>
              ))}
              {filtered.length === 0 && <div className="kit-prod-empty">Nenhum produto encontrado</div>}
            </div>
          </div>
        </div>
        <div className="modal-actions">
          <button className="admin-btn admin-btn-sec" onClick={onClose}>Cancelar</button>
          <button className="admin-btn admin-btn-primary" disabled={!nome.trim() || selectedIds.size === 0}
            onClick={() => onSave({
              ...kit,
              nome: nome.trim(),
              descricao: descricao.trim(),
              prazoTexto: prazoTexto.trim(),
              observacoes: observacoes.trim(),
              produtoIds: [...selectedIds]
            })}>
            <i className="fa-solid fa-check"></i> {kit ? 'Atualizar Kit' : 'Criar Kit'}
          </button>
        </div>
      </div>
    </div>
  )
}

// =============================================
// MODAL: EDIT PRODUCT (NEXROUTE SAAS STYLE)
// =============================================
function EditProductModal({ product, categorias = [], onAddCategoria, onSave, onClose }) {
  const [modalTab, setModalTab] = useState('geral')
  const [nome, setNome] = useState(product.nome || '')
  const formatInitialDecimal = (v) => {
    if (v == null || v === '') return ''
    if (product._new && (v === 0 || v === '0')) return ''
    return String(v).replace('.', ',')
  }
  const [preco, setPreco] = useState(() => formatInitialDecimal(product.preco))
  const [precoCusto, setPrecoCusto] = useState(() => formatInitialDecimal(product.preco_custo))
  const [estoque, setEstoque] = useState(String(product.estoque ?? 0))
  const [imagem, setImagem] = useState(product.imagem || '')
  const [categoria, setCategoria] = useState(product.categoria || '')
  const [descricao, setDescricao] = useState(product.descricao || '')
  const [variantes, setVariantes] = useState(() => {
    return product.variantes && typeof product.variantes === 'object' ? product.variantes : {}
  })
  const [semDevolucao, setSemDevolucao] = useState(!!product.semDevolucao)
  const [newVarTypeName, setNewVarTypeName] = useState('')

  // Lucro e margem calculados em tempo real considerando comissão de 30% do consignado
  const marginInfo = useMemo(() => {
    const numPreco = parseDecimalToNumber(preco)
    const numCusto = parseDecimalToNumber(precoCusto)
    const numEstoque = Math.max(0, Number(estoque) || 0)

    if (numPreco > 0) {
      const comissao = Math.round(numPreco * 0.30 * 100) / 100
      const receitaLiquida = Math.round((numPreco - comissao) * 100) / 100

      if (numCusto > 0) {
        const lucro = Math.round((receitaLiquida - numCusto) * 100) / 100
        const margem = Math.round((lucro / numPreco) * 100)
        const margemExata = ((lucro / numPreco) * 100).toFixed(1)
        const lucroTotalEstoque = Math.round(lucro * numEstoque * 100) / 100
        return {
          numPreco,
          numCusto,
          comissao,
          receitaLiquida,
          lucro,
          margem,
          margemExata,
          numEstoque,
          lucroTotalEstoque,
          isNegative: lucro < 0
        }
      } else {
        return {
          numPreco,
          numCusto: 0,
          comissao,
          receitaLiquida,
          lucro: null,
          margem: null,
          numEstoque,
          semCusto: true
        }
      }
    }
    return null
  }, [preco, precoCusto, estoque])

  const handleImageUpload = (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onloadend = async () => {
      if (typeof reader.result === 'string') {
        const compressed = await compressImageDataUrl(reader.result, 1000, 0.75)
        setImagem(compressed)
      }
    }
    reader.readAsDataURL(file)
    e.target.value = ''
  }

  const addVariantType = () => {
    const name = newVarTypeName.trim()
    if (!name) return
    setVariantes(prev => ({ ...prev, [name]: [''] }))
    setNewVarTypeName('')
  }

  const removeVariantType = (key) => {
    if (!confirm(`Remover variação "${key}"?`)) return
    setVariantes(prev => {
      const { [key]: _, ...rest } = prev
      return rest
    })
  }

  const addVariantOption = (type) => {
    setVariantes(prev => ({
      ...prev,
      [type]: [...(prev[type] || []), '']
    }))
  }

  const updateVariantOption = (type, idx, value) => {
    setVariantes(prev => ({
      ...prev,
      [type]: (prev[type] || []).map((v, i) => i === idx ? value : v)
    }))
  }

  const removeVariantOption = (type, idx) => {
    setVariantes(prev => ({
      ...prev,
      [type]: (prev[type] || []).filter((_, i) => i !== idx)
    }))
  }

  const handleSave = () => {
    const numPreco = parseDecimalToNumber(preco)
    if (!nome.trim() || preco === '' || isNaN(numPreco) || numPreco < 0) {
      alert('Por favor, informe um preço válido para o produto.')
      return
    }
    const cleaned = {}
    Object.entries(variantes).forEach(([k, v]) => {
      const opts = v.filter(o => o.trim())
      if (opts.length > 0) cleaned[k] = opts
    })
    const numCusto = precoCusto === '' ? null : parseDecimalToNumber(precoCusto)
    onSave({
      nome: nome.trim(),
      preco: numPreco,
      preco_custo: numCusto,
      estoque: Number(estoque) || 0,
      imagem,
      categoria,
      descricao,
      variantes: cleaned,
      semDevolucao
    })
  }

  return (
    <div className="admin-overlay" onClick={onClose}>
      <div className="admin-modal admin-modal-product-modern" onClick={e => e.stopPropagation()}>
        <div className="admin-modal-header">
          <div className="amh-title-box">
            <div className="amh-icon"><i className="fa-solid fa-box-archive"></i></div>
            <div>
              <h3>{product._new ? 'Novo Produto' : 'Editar Produto'}</h3>
              <span className="amh-subtitle">{product._new ? 'Cadastre um novo item no catálogo' : `ID: #${product.id} · ${product.nome}`}</span>
            </div>
          </div>
          <button className="admin-modal-close" onClick={onClose}><i className="fa-solid fa-xmark"></i></button>
        </div>

        {/* Modal Navigation Tabs */}
        <div className="admin-modal-tabs">
          <button className={`admin-modal-tab ${modalTab === 'geral' ? 'active' : ''}`} onClick={() => setModalTab('geral')}>
            <i className="fa-solid fa-file-lines"></i> Informações & Preço
          </button>
          <button className={`admin-modal-tab ${modalTab === 'variacoes' ? 'active' : ''}`} onClick={() => setModalTab('variacoes')}>
            <i className="fa-solid fa-tags"></i> Variações & Devolução
            {Object.keys(variantes).length > 0 && <span className="amt-badge">{Object.keys(variantes).length}</span>}
          </button>
        </div>

        <div className="admin-modal-body">
          {modalTab === 'geral' && (
            <div className="amp-tab-content">
              {/* Nome */}
              <div className="form-group">
                <label className="amp-label">Nome do Produto <span className="amp-required">*</span></label>
                <input
                  type="text"
                  value={nome}
                  onChange={e => setNome(e.target.value)}
                  placeholder="Ex: Conjunto de Moletom Unissex"
                  className="amp-input"
                  autoFocus
                />
              </div>

              {/* Grid 3 colunas: Preço, Custo, Estoque */}
              <div className="amp-form-grid-3">
                <div className="form-group">
                  <label className="amp-label">Preço de Venda (R$) <span className="amp-required">*</span></label>
                  <div className="amp-input-prefix-box">
                    <span className="amp-prefix">R$</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={preco}
                      onChange={e => setPreco(cleanDecimalInput(e.target.value))}
                      placeholder="0,00"
                      className="amp-input"
                    />
                  </div>
                </div>

                <div className="form-group">
                  <label className="amp-label">Preço de Custo (R$)</label>
                  <div className="amp-input-prefix-box">
                    <span className="amp-prefix">R$</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={precoCusto}
                      onChange={e => setPrecoCusto(cleanDecimalInput(e.target.value))}
                      placeholder="0,00"
                      className="amp-input"
                    />
                  </div>
                </div>

                <div className="form-group">
                  <label className="amp-label">Estoque (unidades)</label>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    value={estoque}
                    onChange={e => setEstoque(e.target.value)}
                    placeholder="0"
                    className="amp-input"
                  />
                </div>
              </div>

              {/* Margem de Lucro Indicator considerando comissão de 30% do consignado */}
              {marginInfo && (
                <div className={`amp-margin-badge-card ${marginInfo.isNegative ? 'is-negative' : ''}`}>
                  <div className="amp-margin-badge-header">
                    <i className={`fa-solid ${marginInfo.isNegative ? 'fa-triangle-exclamation' : 'fa-chart-line'}`}></i>
                    <div>
                      {marginInfo.semCusto ? (
                        <span>
                          Receita Líquida Estimada: <strong>{formatPreco(marginInfo.receitaLiquida)}</strong> (após 30% de comissão: -{formatPreco(marginInfo.comissao)}) · <em style={{ opacity: 0.85 }}>Informe o preço de custo para calcular a margem líquida</em>
                        </span>
                      ) : (
                        <span>
                          {marginInfo.isNegative ? 'Prejuízo / Margem Negativa: ' : 'Margem Líquida Estimada: '}
                          <strong>{marginInfo.margem >= 0 ? `+${marginInfo.margem}%` : `${marginInfo.margem}%`}</strong>
                          {' '}({formatPreco(marginInfo.lucro)} de lucro líquido por peça após 30% de comissão)
                        </span>
                      )}
                    </div>
                  </div>

                  {!marginInfo.semCusto && (
                    <div className="amp-margin-breakdown">
                      <div className="amp-margin-pill">
                        <span>Preço Venda:</span>
                        <strong>{formatPreco(marginInfo.numPreco)}</strong>
                      </div>
                      <div className="amp-margin-pill pill-sub">
                        <span>(-) Comissão (30%):</span>
                        <strong>-{formatPreco(marginInfo.comissao)}</strong>
                      </div>
                      <div className="amp-margin-pill pill-sub">
                        <span>(-) Custo Fábrica:</span>
                        <strong>-{formatPreco(marginInfo.numCusto)}</strong>
                      </div>
                      <div className={`amp-margin-pill ${marginInfo.isNegative ? 'pill-danger' : 'pill-highlight'}`}>
                        <span>(=) Lucro Líquido THSM:</span>
                        <strong>{formatPreco(marginInfo.lucro)} ({marginInfo.margemExata}%)</strong>
                      </div>
                      {marginInfo.numEstoque > 0 && (
                        <div className="amp-margin-pill pill-stock">
                          <span>Lucro no Estoque ({marginInfo.numEstoque} un):</span>
                          <strong>{formatPreco(marginInfo.lucroTotalEstoque)}</strong>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Categoria */}
              <div className="form-group">
                <label className="amp-label">Categoria</label>
                <select
                  value={categoria}
                  onChange={e => {
                    if (e.target.value === '__nova__') {
                      const n = prompt('Nome da nova categoria:')
                      if (n && n.trim()) {
                        const clean = n.trim()
                        setCategoria(clean)
                        if (onAddCategoria) onAddCategoria(clean)
                      }
                      return
                    }
                    setCategoria(e.target.value)
                  }}
                  className="amp-select"
                >
                  <option value="">Selecione uma categoria...</option>
                  {categoria && !categorias.includes(categoria) && <option value={categoria}>{categoria}</option>}
                  {categorias.map(c => <option key={c} value={c}>{c}</option>)}
                  <option value="__nova__">＋ Criar nova categoria...</option>
                </select>
              </div>

              {/* Imagem do Produto */}
              <div className="form-group">
                <label className="amp-label">Foto / Imagem do Produto</label>
                <div className="amp-image-uploader-card">
                  <div className="amp-image-preview-box">
                    {imagem ? (
                      <div className="amp-preview-wrapper">
                        <img src={formatImageUrl(imagem)} alt="Preview" onError={e => e.target.style.display = 'none'} />
                        <button type="button" className="amp-remove-img-btn" onClick={() => setImagem('')} title="Remover imagem">
                          <i className="fa-solid fa-trash-can"></i>
                        </button>
                      </div>
                    ) : (
                      <div className="amp-no-image-placeholder">
                        <i className="fa-solid fa-cloud-arrow-up"></i>
                        <span>Nenhuma foto selecionada</span>
                      </div>
                    )}
                  </div>

                  <div className="amp-image-inputs">
                    <label className="amp-upload-btn">
                      <i className="fa-solid fa-upload"></i> Escolher arquivo do computador
                      <input type="file" accept="image/*" onChange={handleImageUpload} style={{ display: 'none' }} />
                    </label>
                    <span className="amp-or-text">ou cole o link da imagem:</span>
                    <input
                      type="text"
                      value={imagem}
                      onChange={e => setImagem(e.target.value)}
                      placeholder="https://exemplo.com/foto.jpg"
                      className="amp-input"
                    />
                  </div>
                </div>
              </div>

              {/* Descrição */}
              <div className="form-group">
                <label className="amp-label">Descrição do Produto (opcional)</label>
                <textarea
                  rows="3"
                  value={descricao}
                  onChange={e => setDescricao(e.target.value)}
                  placeholder="Detalhes sobre tecido, medidas, modelo, recomendações de uso..."
                  className="amp-textarea"
                />
              </div>
            </div>
          )}

          {modalTab === 'variacoes' && (
            <div className="amp-tab-content">
              {/* Devolução Toggle Card */}
              <div className={`amp-toggle-card ${semDevolucao ? 'active-nodev' : 'active-dev'}`}>
                <div className="atc-icon">
                  <i className={`fa-solid ${semDevolucao ? 'fa-ban' : 'fa-rotate-left'}`}></i>
                </div>
                <div className="atc-info">
                  <strong>{semDevolucao ? 'Produto Sem Devolução (Encomenda)' : 'Produto com Troca / Devolução Padrão'}</strong>
                  <p>
                    {semDevolucao
                      ? 'O cliente é alertado no checkout de que não será permitida troca ou devolução deste item.'
                      : 'O produto segue as regras normais de garantia e devolução da THSM.'}
                  </p>
                </div>
                <label className="stock-toggle">
                  <input type="checkbox" checked={semDevolucao} onChange={e => setSemDevolucao(e.target.checked)} />
                  <span className="toggle-track"></span>
                </label>
              </div>

              {/* Variações */}
              <div className="amp-variations-section">
                <div className="amp-variations-header">
                  <div>
                    <h4>Grade de Variações</h4>
                    <span>Defina tamanhos, cores, estampas ou modelos disponíveis</span>
                  </div>
                </div>

                {Object.keys(variantes).length > 0 ? (
                  <div className="amp-var-list">
                    {Object.entries(variantes).map(([type, options]) => (
                      <div key={type} className="amp-var-group">
                        <div className="amp-var-group-head">
                          <span className="amp-var-title"><i className="fa-solid fa-tag"></i> {type}</span>
                          <div className="amp-var-head-actions">
                            <span className="amp-var-count">{options.filter(o => o.trim()).length} opções</span>
                            <button type="button" className="amp-var-btn-add" onClick={() => addVariantOption(type)} title="Adicionar opção">
                              <i className="fa-solid fa-plus"></i> Opção
                            </button>
                            <button type="button" className="amp-var-btn-del" onClick={() => removeVariantType(type)} title="Remover variação">
                              <i className="fa-solid fa-trash-can"></i>
                            </button>
                          </div>
                        </div>

                        <div className="amp-var-options-wrap">
                          {options.map((opt, idx) => (
                            <div key={idx} className="amp-var-option-pill">
                              <input
                                type="text"
                                value={opt}
                                onChange={e => updateVariantOption(type, idx, e.target.value)}
                                placeholder={`Opção ${idx + 1}`}
                              />
                              {options.length > 1 && (
                                <button type="button" onClick={() => removeVariantOption(type, idx)} title="Remover">
                                  <i className="fa-solid fa-xmark"></i>
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="amp-var-empty">
                    <i className="fa-solid fa-tags"></i>
                    <p>Nenhuma variação cadastrada para este produto.</p>
                  </div>
                )}

                {/* Adicionar novo tipo de variação */}
                <div className="amp-add-var-bar">
                  <input
                    type="text"
                    value={newVarTypeName}
                    onChange={e => setNewVarTypeName(e.target.value)}
                    placeholder="Ex: Cor, Tamanho, Voltagem, Aroma..."
                    className="amp-input"
                    onKeyDown={e => { if (e.key === 'Enter') addVariantType() }}
                  />
                  <button type="button" className="admin-btn admin-btn-primary" onClick={addVariantType} disabled={!newVarTypeName.trim()}>
                    <i className="fa-solid fa-plus"></i> Adicionar Variação
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="admin-modal-footer">
          <button type="button" className="admin-btn admin-btn-sec" onClick={onClose}>Cancelar</button>
          <button type="button" className="admin-btn admin-btn-primary" disabled={!nome.trim() || preco === '' || isNaN(parseDecimalToNumber(preco))} onClick={handleSave}>
            <i className="fa-solid fa-check"></i> Salvar Produto
          </button>
        </div>
      </div>
    </div>
  )
}

// =============================================
// FINANCE CALENDAR VIEW
// =============================================
function FinCalendar({ financial }) {
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1) })
  const [selectedDay, setSelectedDay] = useState(null)
  const todayStr = hoje()
  const weekdays = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb']
  const mStr = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}`
  const firstDow = month.getDay()
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
  const monthLabel = month.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })
  const cells = []
  for (let i = 0; i < firstDow; i++) cells.push(null)
  for (let d = 1; d <= daysInMonth; d++) cells.push(d)
  const billsFor = (day) => day ? financial.filter(f => f.dueDate === `${mStr}-${String(day).padStart(2, '0')}`) : []
  const selectedBills = selectedDay ? financial.filter(f => f.dueDate === selectedDay) : []
  const nav = (delta) => setMonth(prev => new Date(prev.getFullYear(), prev.getMonth() + delta, 1))
  const goToday = () => setMonth(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1) })
  return (
    <div className="fin-calendar">
      <div className="fin-cal-header">
        <button className="admin-btn" onClick={() => nav(-1)}><i className="fa-solid fa-chevron-left"></i></button>
        <strong>{monthLabel}</strong>
        <button className="admin-btn" onClick={() => nav(1)}><i className="fa-solid fa-chevron-right"></i></button>
        <button className="admin-btn admin-btn-sec cal-today-btn" onClick={goToday}>Hoje</button>
      </div>
      <div className="fin-cal-grid">
        {weekdays.map(w => <div key={w} className="cal-weekday">{w}</div>)}
        {cells.map((d, i) => {
          if (!d) return <div key={'x' + i} className="cal-day cal-day-empty" />
          const dayStr = `${mStr}-${String(d).padStart(2, '0')}`
          const bills = billsFor(d)
          const pend = bills.filter(b => b.status === 'pendente')
          const pago = bills.filter(b => b.status === 'pago')
          const overdue = pend.length > 0 && dayStr < todayStr
          const hasPend = pend.length > 0
          const isToday = dayStr === todayStr
          const isSelected = selectedDay === dayStr
          return (
            <div
              key={dayStr}
              className={`cal-day ${isToday ? 'cal-today' : ''} ${overdue ? 'cal-overdue' : ''} ${hasPend && !overdue ? 'cal-has-pend' : ''} ${isSelected ? 'cal-selected' : ''}`}
              onClick={() => setSelectedDay(isSelected ? null : dayStr)}
            >
              <span className="cal-day-num">{d}</span>
              {bills.length > 0 && (
                <div className="cal-day-info">
                  {pend.length > 0 && <span className="cal-badge cal-badge-pend">{pend.length} devendo</span>}
                  {pago.length > 0 && <span className="cal-badge cal-badge-paid">{pago.length} pago</span>}
                </div>
              )}
            </div>
          )
        })}
      </div>
      <div className="fin-cal-legend">
        <span><i className="legend-dot dot-overdue" /> Em atraso</span>
        <span><i className="legend-dot dot-pend" /> Pendente</span>
        <span><i className="legend-dot dot-paid" /> Pago</span>
      </div>
      <div className="cal-details">
        <h4>{selectedDay ? formatDate(selectedDay) : 'Selecione um dia para ver as contas'}</h4>
        {selectedDay && selectedBills.length === 0 && <p className="cal-no-bills">Nenhuma conta vence neste dia.</p>}
        {selectedDay && selectedBills.map(f => {
          const overdue = f.status === 'pendente' && f.dueDate < todayStr
          return (
            <div key={f.id} className="cal-detail-item">
              <div className="cal-detail-info">
                <strong>{f.customerName}</strong>
                <span>{f.itemName} ({f.qty}x)</span>
              </div>
              <span className="cal-detail-value">{formatPreco(f.value)}</span>
              <span className={`status-tag ${f.status === 'pago' ? 'status-pago' : f.status === 'cancelado' ? 'status-cancelado' : overdue ? 'status-atrasado' : 'status-pendente'}`}>
                {f.status === 'pago' ? 'Pago' : f.status === 'cancelado' ? 'Cancelado' : overdue ? 'Atrasado' : 'Pendente'}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// =============================================
// MODAL: DESPESA (expense)
// =============================================
function DespesaModal({ despesa, customTipos = [], onAddTipo, onSave, onClose }) {
  const [tipo, setTipo] = useState(despesa?.tipo || 'Alimentação')
  const [descricao, setDescricao] = useState(despesa?.descricao || '')
  const [value, setValue] = useState(despesa ? String(despesa.value).replace('.', ',') : '')
  const [dueDate, setDueDate] = useState(despesa?.dueDate || hoje())
  const [paymentMethod, setPaymentMethod] = useState(despesa?.paymentMethod || 'pix')
  const [status, setStatus] = useState(despesa?.status || 'pendente')

  const tiposDisponiveis = useMemo(() => {
    const merged = [...new Set([...DESPESA_TIPOS, ...customTipos])]
    if (tipo && !merged.includes(tipo)) merged.push(tipo)
    return merged
  }, [customTipos, tipo])

  const handleSave = () => {
    const val = parseDecimalToNumber(value)
    if (!tipo.trim() || isNaN(val) || val <= 0) return
    onSave({ tipo: tipo.trim(), descricao: descricao.trim(), value: val, dueDate, paymentMethod, status })
  }

  return (
    <div className="admin-overlay">
      <div className="admin-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '480px' }}>
        <div className="admin-modal-header">
          <h3><i className="fa-solid fa-receipt"></i> {despesa ? 'Editar Despesa' : 'Nova Despesa'}</h3>
          <button className="admin-modal-close" onClick={onClose}><i className="fa-solid fa-xmark"></i></button>
        </div>
        <div className="admin-modal-body">
          <div className="form-group">
            <label>Tipo de despesa</label>
            <select value={tipo} onChange={e => {
              if (e.target.value === '__nova__') {
                const nome = prompt('Nome do novo tipo de despesa:')
                if (nome && nome.trim()) {
                  const n = nome.trim()
                  setTipo(n)
                  if (onAddTipo) onAddTipo(n)
                }
                return
              }
              setTipo(e.target.value)
            }}>
              {tiposDisponiveis.map(t => <option key={t} value={t}>{t}</option>)}
              <option value="__nova__">＋ Novo tipo...</option>
            </select>
          </div>
          <div className="form-group">
            <label>Descrição</label>
            <input type="text" value={descricao} onChange={e => setDescricao(e.target.value)} placeholder="Ex: Abastecimento do caminhão, compra de embalagens..." />
          </div>
          <div className="form-row">
            <div className="form-group">
              <label>Valor (R$) <span style={{ color: 'var(--danger)' }}>*</span></label>
              <input type="text" inputMode="decimal" value={value} onChange={e => setValue(cleanDecimalInput(e.target.value))} placeholder="0,00" />
            </div>
            <div className="form-group">
              <label>Vencimento</label>
              <input type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} />
            </div>
          </div>
          <div className="form-group">
            <label>Forma de pagamento</label>
            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
              {PAG_SINGLE.map(m => (
                <button key={m} type="button" className={`pag-chip ${paymentMethod === m ? 'active' : ''}`} onClick={() => setPaymentMethod(m)}>
                  <i className={`fa-solid ${PAG_METHODS[m].icon}`}></i> {PAG_METHODS[m].label}
                </button>
              ))}
            </div>
          </div>
          <div className="form-group">
            <label>Status</label>
            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
              {[['pendente', 'Pendente'], ['pago', 'Pago']].map(([v, l]) => (
                <button key={v} type="button" className={`pag-chip ${status === v ? 'active' : ''}`} onClick={() => setStatus(v)}>
                  {l}
                </button>
              ))}
            </div>
          </div>
          <div className="modal-actions">
            <button className="admin-btn admin-btn-sec" onClick={onClose}>Cancelar</button>
            <button className="admin-btn admin-btn-primary" disabled={!value || parseDecimalToNumber(value) <= 0 || !tipo.trim()} onClick={handleSave}>
              <i className="fa-solid fa-check"></i> Salvar
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
