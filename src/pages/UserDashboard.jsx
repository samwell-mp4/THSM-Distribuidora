import { useState, useMemo, useEffect, useRef } from 'react'
import { supabase, upsertOrder, upsertFinancial, deleteOrder as supabaseDeleteOrder, upsertUser, saveUserViaWebhook, flushPendingOrders, samePhone, formatImageUrl } from '../lib/supabase'
import { compressImageDataUrl } from '../lib/image'
import { searchMatches } from '../lib/search'
import AddressForm from '../components/AddressForm'
import './Admin.css'
import './UserDashboard.css'

const LS_ORDERS = 'thsm_user_orders'
const LS_FINANCIAL = 'thsm_user_financial'
const LS_SESSAO = 'thsm_sessao'
const LS_SHOP_CART = 'thsm_user_shop_cart'

function formatPreco(v) {
  return `R$ ${Number(v).toFixed(2).replace('.', ',')}`
}

function formatDate(str) {
  if (!str) return '-'
  const d = new Date(str + (str.length <= 10 ? 'T12:00:00' : ''))
  return d.toLocaleDateString('pt-BR')
}

export function getDueStatus(dueDateStr, paidDateStr, status) {
  if (status === 'pago') {
    return { type: 'paid', days: 0, label: paidDateStr ? `Pago em ${formatDate(paidDateStr)}` : 'Pago' }
  }
  if (!dueDateStr) {
    return { type: 'pending', days: 0, label: 'Pendente' }
  }
  const today = new Date(hoje() + 'T12:00:00').getTime()
  const due = new Date(dueDateStr + 'T12:00:00').getTime()
  const diff = Math.round((due - today) / (1000 * 60 * 60 * 24))

  if (diff < 0) {
    const overdueDays = Math.abs(diff)
    return { type: 'overdue', days: overdueDays, label: `Venceu há ${overdueDays} ${overdueDays === 1 ? 'dia' : 'dias'}` }
  }
  if (diff === 0) {
    return { type: 'today', days: 0, label: 'Vence hoje' }
  }
  return { type: 'future', days: diff, label: `Faltam ${diff} ${diff === 1 ? 'dia' : 'dias'}` }
}

function hoje() {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function getUserOrderStatusInfo(status) {
  const st = String(status || '').toLowerCase().trim()
  switch (st) {
    case 'pre-pedido':
      return { label: 'Pré-Pedido', className: 'status-pre-pedido' }
    case 'pendente':
      return { label: 'Pendente', className: 'status-pendente' }
    case 'confirmado':
      return { label: 'Confirmado', className: 'status-confirmado' }
    case 'em-andamento':
      return { label: 'Em Andamento', className: 'status-em-andamento' }
    case 'em-rota':
      return { label: 'Em Rota', className: 'status-em-rota' }
    case 'entregue':
      return { label: 'Entregue', className: 'status-entregue' }
    case 'acerto':
    case 'calote_parcial':
    case 'parcial':
      return { label: 'Valor em Aberto', className: 'status-parcial' }
    case 'calote':
    case 'calote_100':
      return { label: 'Pendente', className: 'status-pendente' }
    case 'concluido':
      return { label: 'Concluído', className: 'status-concluido' }
    case 'cancelado':
      return { label: 'Cancelado', className: 'status-cancelado' }
    default:
      if (st.includes('calote')) {
        return { label: 'Valor em Aberto', className: 'status-parcial' }
      }
      return { label: status || 'Pendente', className: `status-${st}` }
  }
}

export function sanitizeUserFacingText(txt) {
  if (!txt) return ''
  return String(txt)
    .replace(/calote\s*parcial/gi, 'Saldo em Aberto')
    .replace(/calote\s*100%/gi, 'Pendente')
    .replace(/calote\w*/gi, 'Pendente')
    .replace(/saldo\s*devedor/gi, 'Saldo em Aberto')
    .replace(/inadimpl[eê]n\w*/gi, 'Em Aberto')
}

function getLS(key) {
  try { const d = localStorage.getItem(key); return d ? JSON.parse(d) : [] } catch { return [] }
}

function setLS(key, data) {
  try { localStorage.setItem(key, JSON.stringify(data)) } catch (e) { console.warn('setLS falha:', key, e) }
}

function normalizeOrder(o) {
  if (!o) return o
  const rawItems = Array.isArray(o.items) ? o.items : Array.isArray(o.itens) ? o.itens : []
  const items = rawItems.map(i => ({
    ...i,
    id: i.id != null ? i.id : Math.random(),
    nome: i.nome || i.displayName || 'Item',
    qty: Number(i.qty || i.quantidade || 1),
    preco: Number(i.preco || i.price || 0),
    tipo: i.tipo || 'aprazo'
  }))
  return {
    ...o,
    items,
    itens: items,
    total: Number(o.total != null ? o.total : items.reduce((s, i) => s + i.preco * i.qty, 0))
  }
}

export default function UserDashboard({ produtos = [], onVoltar, initialOrderId, currentUser, onUpdateUser }) {
  const [tab, setTab] = useState(() => sessionStorage.getItem('thsm_user_tab') || 'pedidos')
  useEffect(() => { sessionStorage.setItem('thsm_user_tab', tab) }, [tab])
  const [finFilter, setFinFilter] = useState('todas')
  const [selectedOrder, setSelectedOrder] = useState(null)
  const [prodSearch, setProdSearch] = useState('')
  const [showComanda, setShowComanda] = useState(null)
  const [prodCategoria, setProdCategoria] = useState('TODOS')
  const [orderSearch, setOrderSearch] = useState('')
  const [orderDateStart, setOrderDateStart] = useState('')
  const [orderDateEnd, setOrderDateEnd] = useState('')
  const [orderStatusFilter, setOrderStatusFilter] = useState('todos')
  const [orderSortBy, setOrderSortBy] = useState('recentes')
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [editPreOrder, setEditPreOrder] = useState(false)
  const [editedPreItems, setEditedPreItems] = useState([])
  const [preAddSearch, setPreAddSearch] = useState('')
  const [preAddCart, setPreAddCart] = useState({})
  const [preAddCartOrder, setPreAddCartOrder] = useState([])
  const [showUserDelivery, setShowUserDelivery] = useState(null)
  const [userReturnQtys, setUserReturnQtys] = useState({})
  const [userPayQtys, setUserPayQtys] = useState({})
  const [identityPreview, setIdentityPreview] = useState('')
  const [addressPreview, setAddressPreview] = useState('')
  const [finalizing, setFinalizing] = useState(false)
  const [finSearch, setFinSearch] = useState('')
  const [finDateStart, setFinDateStart] = useState('')
  const [finDateEnd, setFinDateEnd] = useState('')
  const [editNome, setEditNome] = useState(() => currentUser?.nome || '')
  const [editEmail, setEditEmail] = useState(() => currentUser?.email || '')
  const [editTelefone, setEditTelefone] = useState(() => currentUser?.telefone || '')
  const [editCpf, setEditCpf] = useState(() => currentUser?.cpf || currentUser?.endereco?.cpf || '')
  const [editSenha, setEditSenha] = useState(() => currentUser?.endereco?.senha || '')
  const [editEndereco, setEditEndereco] = useState(() => ({
    cep: currentUser?.endereco?.cep || '',
    estado: currentUser?.endereco?.estado || '',
    cidade: currentUser?.endereco?.cidade || '',
    bairro: currentUser?.endereco?.bairro || '',
    rua: currentUser?.endereco?.rua || '',
    numero: currentUser?.endereco?.numero || '',
    complemento: currentUser?.endereco?.complemento || ''
  }))
  const [savingProfile, setSavingProfile] = useState(false)
  const [shopCart, setShopCart] = useState(() => {
    try {
      const saved = localStorage.getItem(LS_SHOP_CART)
      return saved ? JSON.parse(saved) : {}
    } catch {
      return {}
    }
  })

  useEffect(() => {
    try {
      if (shopCart && Object.keys(shopCart).length > 0) {
        localStorage.setItem(LS_SHOP_CART, JSON.stringify(shopCart))
      } else {
        localStorage.removeItem(LS_SHOP_CART)
      }
    } catch (e) {
      console.warn('Erro ao salvar shopCart no localStorage:', e)
    }
  }, [shopCart])

  const [checkoutLoading, setCheckoutLoading] = useState(false)
  const [shopCartOpen, setShopCartOpen] = useState(false)
  const [shopSelectedProd, setShopSelectedProd] = useState(null)
  const [shopModalQty, setShopModalQty] = useState(1)
  const [shopImgErrors, setShopImgErrors] = useState({})

  const handleShopImgError = (id) => {
    setShopImgErrors(prev => ({ ...prev, [id]: true }))
  }

  const updateShopQty = (prod, rawQty) => {
    const n = parseInt(rawQty, 10)
    if (isNaN(n) || n <= 0) {
      setShopCart(prev => {
        const next = { ...prev }
        delete next[prod.id]
        return next
      })
      return
    }
    const maxStock = Number(prod.estoque) > 0 ? Number(prod.estoque) : Infinity
    const clamped = Math.min(n, maxStock)
    setShopCart(prev => ({ ...prev, [prod.id]: clamped }))
  }

  const handleShopCheckout = async () => {
    const items = Object.entries(shopCart)
      .map(([id, qty]) => {
        const p = produtos.find(x => x.id === id || String(x.id) === String(id))
        const q = Number(qty) || 0
        if (!p || q <= 0) return null
        const foto = p.imagem || p.foto || ''
        return {
          id: p.id,
          nome: p.nome || p.displayName,
          qty: q,
          preco: Number(p.preco) || 0,
          preco_custo: Number(p.preco_custo) || Number(p.custo) || 0,
          foto,
          imagem: foto,
          tipo: 'aprazo'
        }
      })
      .filter(Boolean)

    if (items.length === 0) return

    setCheckoutLoading(true)
    const total = items.reduce((s, i) => s + i.qty * i.preco, 0)
    const orderDate = hoje()
    const dueObj = new Date(orderDate + 'T12:00:00')
    dueObj.setDate(dueObj.getDate() + 60)
    const dueDate = dueObj.toISOString().split('T')[0]

    try {
      const order = {
        id: Date.now(),
        user_id: currentUser?.id || null,
        status: 'pendente',
        pagamento: 'aprazo',
        total_avista: 0,
        total_aprazo: total,
        totalAvista: 0,
        totalAprazo: total,
        total,
        vencimento: dueDate,
        items,
        itens: items,
        customer: {
          nome: currentUser?.nome || '',
          telefone: currentUser?.telefone || '',
          email: currentUser?.email || '',
          endereco: currentUser?.endereco || {}
        },
        date: orderDate,
        created_at: new Date().toISOString()
      }

      const finRecords = items.map(item => {
        const itemVal = Math.round((Number(item.preco) || 0) * (Number(item.qty) || 0) * 100) / 100
        const costVal = Math.round((Number(item.preco_custo) || 0) * (Number(item.qty) || 0) * 100) / 100
        return {
          id: `${order.id}-${item.id}`,
          orderId: order.id,
          customerName: currentUser?.nome || '',
          itemName: item.nome,
          qty: item.qty,
          value: itemVal,
          precoCusto: costVal,
          dueDate,
          paidDate: null,
          status: 'pendente'
        }
      })

      await upsertOrder(order)
      if (finRecords.length > 0) {
        await upsertFinancial(finRecords)
        setFinancial(prev => {
          const next = [...finRecords, ...(prev || [])]
          setLS(LS_FINANCIAL, next)
          return next
        })
      }

      setShopCart({})
      setShopCartOpen(false)
      try { localStorage.removeItem(LS_SHOP_CART) } catch {}
      alert('Pedido realizado com sucesso!')

      setAllOrders(prev => {
        const next = [normalizeOrder(order), ...(prev || [])]
        setLS(LS_ORDERS, next)
        return next
      })
      setTab('pedidos')
    } catch (e) {
      console.error(e)
      alert('Erro ao criar pedido. Tente novamente.')
    } finally {
      setCheckoutLoading(false)
    }
  }

  const initConta = () => {
    setTab('conta')
    if (!currentUser) return
    setEditNome(currentUser.nome || '')
    setEditEmail(currentUser.email || '')
    setEditTelefone(currentUser.telefone || '')
    setEditCpf(currentUser.cpf || currentUser.endereco?.cpf || '')
    setEditSenha(currentUser.endereco?.senha || '')
    setEditEndereco({
      cep: currentUser.endereco?.cep || '',
      estado: currentUser.endereco?.estado || '',
      cidade: currentUser.endereco?.cidade || '',
      bairro: currentUser.endereco?.bairro || '',
      rua: currentUser.endereco?.rua || '',
      numero: currentUser.endereco?.numero || '',
      complemento: currentUser.endereco?.complemento || ''
    })
  }

  useEffect(() => {
    if (currentUser) {
      setEditNome(currentUser.nome || '')
      setEditEmail(currentUser.email || '')
      setEditTelefone(currentUser.telefone || '')
      setEditCpf(currentUser.cpf || currentUser.endereco?.cpf || '')
      setEditSenha(currentUser.endereco?.senha || '')
      setEditEndereco({
        cep: currentUser.endereco?.cep || '',
        estado: currentUser.endereco?.estado || '',
        cidade: currentUser.endereco?.cidade || '',
        bairro: currentUser.endereco?.bairro || '',
        rua: currentUser.endereco?.rua || '',
        numero: currentUser.endereco?.numero || '',
        complemento: currentUser.endereco?.complemento || ''
      })
    }
  }, [currentUser])

  const saveProfile = async () => {
    if (!currentUser || !currentUser.telefone) {
      alert('Sessão inválida ou expirada. Faça login novamente.')
      return
    }
    if (!editNome.trim()) { alert('Nome é obrigatório'); return }
    if (!editCpf.trim()) { alert('CPF é obrigatório'); return }
    setSavingProfile(true)
    try {
      const userPhone = editTelefone ? editTelefone : currentUser.telefone
      const userId = samePhone(currentUser.telefone, userPhone) ? currentUser.id : null
      const updatedPayload = {
        ...currentUser,
        id: userId,
        nome: editNome.trim(),
        email: editEmail.trim(),
        telefone: userPhone,
        cpf: editCpf.trim(),
        endereco: { ...(currentUser?.endereco || {}), ...editEndereco, cpf: editCpf.trim(), senha: editSenha || currentUser?.endereco?.senha || '' }
      }
      console.log('[Minha Conta] Salvando dados via webhook:', updatedPayload)
      
      const saved = await saveUserViaWebhook(updatedPayload)
      setLS(LS_SESSAO, saved)
      if (onUpdateUser) onUpdateUser(saved)
      alert('Dados salvos com sucesso!')
    } catch (e) {
      console.error('[Minha Conta] Erro de exceção em saveProfile:', e)
      alert('Erro ao salvar. Tente novamente.')
    } finally {
      setSavingProfile(false)
    }
  }

  const [allOrders, setAllOrders] = useState(() => (getLS(LS_ORDERS) || []).map(normalizeOrder))
  const [financial, setFinancial] = useState(() => getLS(LS_FINANCIAL))
  const [orderAccessMsg, setOrderAccessMsg] = useState('')

  const normPhone = (p) => (p || '').replace(/\D/g, '')

  const belongsToUser = (o) => {
    if (!o || !currentUser) return false
    const userId = currentUser.id ? String(currentUser.id) : null
    if (userId && (String(o.user_id) === userId || String(o.userId) === userId)) return true
    const userEmail = (currentUser.email || '').toLowerCase().trim()
    if (userEmail && o.customer?.email && (o.customer.email || '').toLowerCase().trim() === userEmail) return true
    const orderPhone = o.customer?.telefone || o.telefone || o.customerTelefone || o.customer?.endereco?.telefone
    return samePhone(orderPhone, currentUser.telefone)
  }

  // Order tracking link (?pedido=ID): load the order directly (only da própria conta)
  const initialOrderHandled = useRef(false)
  useEffect(() => { flushPendingOrders() }, [])
  useEffect(() => {
    if (!initialOrderId || initialOrderHandled.current) return
    const order = allOrders.find(o => o.id === initialOrderId)
    if (!order) return
    initialOrderHandled.current = true
    if (belongsToUser(order)) {
      setSelectedOrder(normalizeOrder(order))
    } else {
      setOrderAccessMsg('Este pedido não pertence à conta logada. Entre com a conta que fez o pedido para acompanhá-lo.')
    }
  }, [initialOrderId, allOrders, currentUser])

  useEffect(() => {
    if (!initialOrderId || initialOrderHandled.current) return
    supabase.from('pedidos').select('*').eq('id', initialOrderId).maybeSingle().then(async ({ data }) => {
      if (!data) {
        setOrderAccessMsg('Pedido não encontrado ou ainda não registrado.')
        initialOrderHandled.current = true
        return
      }
      const raw = data.data && typeof data.data === 'object' ? { ...data.data, user_id: data.user_id, status: data.status } : data
      const order = normalizeOrder(raw)
      setAllOrders(prev => prev.some(o => o.id === order.id) ? prev : [order, ...prev])
      if (currentUser) {
        if (belongsToUser(order)) {
          setSelectedOrder(order)
          initialOrderHandled.current = true
        } else {
          setOrderAccessMsg('Este pedido não pertence à conta logada. Confira se você está com a conta correta.')
          initialOrderHandled.current = true
        }
      }
      const { data: finData } = await supabase.from('financeiro').select('*').eq('order_id', initialOrderId)
      if (finData?.length) {
        const records = finData.map(f => f.data || f)
        setFinancial(prev => {
          const map = new Map()
          records.forEach(r => map.set(r.id, r))
          prev.forEach(r => map.set(r.id, r))
          const merged = Array.from(map.values())
          setLS(LS_FINANCIAL, merged)
          return merged
        })
      }
    }).catch(e => console.error('Erro ao carregar pedido do link:', e))
  }, [initialOrderId, currentUser])

  useEffect(() => {
    if (!currentUser?.telefone && !currentUser?.id) return
    const rawDigits = String(currentUser.telefone || '').replace(/\D/g, '')
    const telWith55 = rawDigits ? (rawDigits.startsWith('55') ? rawDigits : '55' + rawDigits) : ''
    const telNo55 = rawDigits ? rawDigits.replace(/^55/, '') : ''
    const userId = currentUser.id || null

    const conds = []
    if (userId) conds.push(`user_id.eq.${userId}`)
    if (telWith55) {
      conds.push(`data->customer->>telefone.eq.${telWith55}`)
      conds.push(`data->>telefone.eq.${telWith55}`)
    }
    if (telNo55) {
      conds.push(`data->customer->>telefone.eq.${telNo55}`)
      conds.push(`data->>telefone.eq.${telNo55}`)
    }
    if (currentUser?.email) {
      const em = (currentUser.email || '').toLowerCase().trim()
      if (em) conds.push(`data->customer->>email.eq.${em}`)
    }

    if (conds.length === 0) return

    supabase.from('pedidos').select('*').or(conds.join(',')).order('created_at', { ascending: false }).then(async ({ data }) => {
      if (data) {
        let deletedSet = new Set()
        try {
          const d = JSON.parse(localStorage.getItem('thsm_deleted_order_ids') || '[]')
          deletedSet = new Set(d.map(String))
        } catch {}
        const fetchedOrders = data.map(r => {
          const raw = r.data && typeof r.data === 'object' ? { ...r.data, user_id: r.user_id, status: r.status } : r
          return normalizeOrder(raw)
        }).filter(o => o && o.id != null && !deletedSet.has(String(o.id)))

        setAllOrders(prev => {
          const map = new Map()
          // 1. Manter pedidos locais salvos no dispositivo (garante que nunca somem)
          ;(prev || []).forEach(o => { if (o && o.id != null) map.set(String(o.id), o) })
          // 2. Mesclar pedidos mais recentes do servidor
          fetchedOrders.forEach(o => { if (o && o.id != null) map.set(String(o.id), o) })
          const merged = Array.from(map.values())
          setLS(LS_ORDERS, merged)
          return merged
        })

        const orderIds = fetchedOrders.filter(o => o && o.id).map(o => o.id)
        if (orderIds.length > 0) {
          const { data: finData } = await supabase.from('financeiro').select('*').in('order_id', orderIds)
          if (finData) {
            const finRecords = finData.map(f => f.data || f)
            setFinancial(prev => {
              const map = new Map()
              ;(prev || []).forEach(f => { if (f && f.id != null) map.set(String(f.id), f) })
              finRecords.forEach(f => { if (f && f.id != null) map.set(String(f.id), f) })
              const merged = Array.from(map.values())
              setLS(LS_FINANCIAL, merged)
              return merged
            })
          }
        }
      }
    }).catch(() => {})
  }, [currentUser])

  const userOrders = useMemo(() => {
    if (!currentUser) return []
    const userPhone = currentUser.telefone || ''
    const userEmail = (currentUser.email || '').toLowerCase().trim()
    const userId = currentUser.id ? String(currentUser.id) : null

    return allOrders
      .filter(o => {
        if (!o) return false
        if (userId && (String(o.user_id) === userId || String(o.userId) === userId)) return true
        if (userEmail && o.customer?.email && (o.customer.email || '').toLowerCase().trim() === userEmail) return true
        const orderPhone = o.customer?.telefone || o.telefone || o.customerTelefone || o.customer?.endereco?.telefone
        if (userPhone && orderPhone && samePhone(orderPhone, userPhone)) return true
        return false
      })
      .map(normalizeOrder)
      .sort((a, b) => new Date(b.created_at || b.createdAt || b.date || 0) - new Date(a.created_at || a.createdAt || a.date || 0))
  }, [allOrders, currentUser])

  const userFinancial = useMemo(() => {
    if (!currentUser) return []
    const orderIds = new Set(userOrders.map(o => String(o.id)))
    return financial.filter(f => f && orderIds.has(String(f.orderId)) && f.status !== 'cancelado')
  }, [financial, userOrders, currentUser])

  const userFinancialOrders = useMemo(() => {
    const groups = new Map()
    userFinancial.forEach(f => {
      const key = String(f.orderId)
      if (!groups.has(key)) {
        const order = userOrders.find(o => String(o.id) === key) || allOrders.find(o => String(o.id) === key) || null
        groups.set(key, {
          orderId: f.orderId,
          order,
          records: [],
          totalValue: 0,
          pendingValue: 0,
          paidValue: 0,
          totalQty: 0,
        })
      }
      const g = groups.get(key)
      const val = Number(f.value) || 0
      const qty = Number(f.qty) || 0
      g.records.push(f)
      g.totalValue += val
      g.totalQty += qty
      if (f.status === 'pago') {
        g.paidValue += val
      } else {
        g.pendingValue += val
      }
    })

    return Array.from(groups.values()).map(g => {
      const pendingRecords = g.records.filter(r => r.status !== 'pago')
      const allPaid = pendingRecords.length === 0
      const dueDates = (allPaid ? g.records : pendingRecords)
        .map(r => r.dueDate)
        .filter(Boolean)
        .sort()
      const dueDate = dueDates[0] || g.order?.vencimento || ''
      const paidDates = g.records.map(r => r.paidDate).filter(Boolean).sort()
      const paidDate = allPaid ? (paidDates[paidDates.length - 1] || '') : ''
      const status = allPaid ? 'pago' : 'pendente'
      const dueInfo = getDueStatus(dueDate, paidDate, status)
      return {
        ...g,
        dueDate,
        paidDate,
        status,
        dueInfo,
      }
    }).sort((a, b) => {
      const da = a.dueDate || '9999-12-31'
      const db = b.dueDate || '9999-12-31'
      return da.localeCompare(db)
    })
  }, [userFinancial, userOrders, allOrders])

  const orderCounts = useMemo(() => {
    return {
      todos: userOrders.length,
      emAberto: userOrders.filter(o => (Number(o.valorEmAberto) > 0) || o.status === 'calote-parcial').length,
      pendentes: userOrders.filter(o => o.status === 'pendente' || o.status === 'pre-pedido').length,
      entregues: userOrders.filter(o => o.status === 'entregue').length,
      concluidos: userOrders.filter(o => o.status === 'concluido').length,
    }
  }, [userOrders])

  const finCounts = useMemo(() => {
    let pend = 0
    let atras = 0
    let pagas = 0
    userFinancialOrders.forEach(g => {
      if (g.dueInfo.type === 'paid') {
        pagas++
      } else if (g.dueInfo.type === 'overdue') {
        atras++
      } else {
        pend++
      }
    })
    return { todas: userFinancialOrders.length, pendente: pend, atrasado: atras, pago: pagas }
  }, [userFinancialOrders])

  const pendentes = userFinancial.filter(f => f.status === 'pendente')
  const pendentesTotal = pendentes.reduce((s, f) => s + (Number(f.value) || 0), 0)
  const atrasados = userFinancial.filter(f => f.status === 'pendente' && getDueStatus(f.dueDate, f.paidDate, f.status).type === 'overdue')
  const atrasadosTotal = atrasados.reduce((s, f) => s + (Number(f.value) || 0), 0)

  const deleteOrder = (id) => {
    if (!confirm('Excluir este pedido?')) return
    const idStr = String(id)
    const updated = allOrders.filter(o => String(o.id) !== idStr)
    setAllOrders(updated)
    setLS(LS_ORDERS, updated)
    try {
      const saved = JSON.parse(localStorage.getItem('thsm_deleted_order_ids') || '[]')
      if (!saved.map(String).includes(idStr)) {
        saved.push(idStr)
        localStorage.setItem('thsm_deleted_order_ids', JSON.stringify(saved))
      }
      const pending = JSON.parse(localStorage.getItem('thsm_pending_orders') || '[]')
      const nextPending = pending.filter(p => String(p.id) !== idStr)
      localStorage.setItem('thsm_pending_orders', JSON.stringify(nextPending))
    } catch {}
    supabaseDeleteOrder(id)
  }

  const getPreAddCartItemsOrdered = () => {
    const ordered = preAddCartOrder.map(id => preAddCart[id]).filter(Boolean)
    const remaining = Object.values(preAddCart).filter(i => i && !preAddCartOrder.some(k => String(k) === String(i.id)))
    return [...ordered, ...remaining].filter(i => (Number(i.qty) || 0) > 0)
  }

  const getMergedPreItems = () => {
    const pending = getPreAddCartItemsOrdered()
    if (pending.length === 0) return editedPreItems
    const copy = [...editedPreItems]
    for (const ni of pending) {
      const existIdx = copy.findIndex(it => String(it.id) === String(ni.id))
      if (existIdx >= 0) {
        copy[existIdx] = {
          ...copy[existIdx],
          qty: (Number(copy[existIdx].qty) || 0) + (Number(ni.qty) || 0)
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
  }

  const savePrePedidoEdits = (currentEditedItems) => {
    if (!selectedOrder) return
    const rawItems = currentEditedItems || getMergedPreItems()
    const validItems = rawItems.filter(i => (Number(i.qty) || 0) > 0)
    const totalAvista = Math.round(validItems.filter(i => i.tipo === 'avista').reduce((s, i) => s + (Number(String(i.preco).replace(',', '.')) || 0) * (Number(i.qty) || 0), 0) * 100) / 100
    const totalAprazo = Math.round(validItems.filter(i => i.tipo === 'aprazo').reduce((s, i) => s + (Number(String(i.preco).replace(',', '.')) || 0) * (Number(i.qty) || 0), 0) * 100) / 100
    const total = Math.round((totalAvista + totalAprazo) * 100) / 100
    const now = Date.now()
    const updated = allOrders.map(o => String(o.id) === String(selectedOrder.id) ? {
      ...o,
      items: validItems,
      totalAvista,
      totalAprazo,
      total,
      lastModified: now,
      updatedAt: now
    } : o)
    setAllOrders(updated)
    setLS(LS_ORDERS, updated)
    setSelectedOrder(prev => ({ ...prev, items: validItems, totalAvista, totalAprazo, total, lastModified: now, updatedAt: now }))
    upsertOrder({ ...selectedOrder, items: validItems, totalAvista, totalAprazo, total, lastModified: now, updatedAt: now })
    setPreAddCart({})
    setPreAddCartOrder([])
    setEditPreOrder(false)
  }

  const finalizarUserEntrega = () => {
    if (!showUserDelivery) return
    setFinalizing(true)
    const order = showUserDelivery
    const returnedItems = []
    const remainingItems = order.items.filter(i => {
      const qty = userReturnQtys[i.id] || 0
      if (qty > 0) returnedItems.push({ ...i, returnedQty: Math.min(qty, i.qty) })
      return (i.qty - qty) > 0
    })
    const adjustedItems = remainingItems.map(i => {
      const qty = userReturnQtys[i.id] || 0
      return { ...i, qty: i.qty - qty }
    })
    const totalAvista = adjustedItems.filter(i => i.tipo === 'avista').reduce((s, i) => s + i.preco * i.qty, 0)
    const totalAprazo = adjustedItems.filter(i => i.tipo === 'aprazo').reduce((s, i) => s + i.preco * i.qty, 0)
    const updatedOrders = allOrders.map(o => o.id === order.id ? {
      ...o,
      items: adjustedItems,
      totalAvista,
      totalAprazo,
      total: totalAvista + totalAprazo,
      status: 'entregue',
      returnedItems,
      identityPhoto: identityPreview || o.identityPhoto || '',
      addressProof: addressPreview || o.addressProof || '',
      deliveredAt: Date.now()
    } : o)
    const updatedFinancial = financial.map(f => {
      if (f.orderId !== order.id) return f
      const item = order.items.find(i => f.id === order.id + '-' + i.id)
      if (!item) return f
      const returnedQty = userReturnQtys[item.id] || 0
      if (returnedQty >= item.qty) return { ...f, status: 'cancelado', paidDate: hoje() }
      const remainingQty = item.qty - returnedQty
      return { ...f, qty: remainingQty, value: item.preco * remainingQty, status: 'pago', paidDate: hoje() }
    })
    setAllOrders(updatedOrders)
    setLS(LS_ORDERS, updatedOrders)
    setFinancial(updatedFinancial)
    setLS(LS_FINANCIAL, updatedFinancial)
    const targetOrder = updatedOrders.find(o => o.id === showUserDelivery.id)
    const orderFinancial = updatedFinancial.filter(f => f.orderId === showUserDelivery.id)
    if (targetOrder) {
      upsertOrder(targetOrder).then(() => {
        if (orderFinancial.length > 0) upsertFinancial(orderFinancial)
      }).catch(e => console.error('Erro ao salvar entrega finalizada:', e))
    }
    setTimeout(() => {
      setFinalizing(false)
      setShowUserDelivery(null)
      setUserReturnQtys({})
      setUserPayQtys({})
      setIdentityPreview('')
      setAddressPreview('')
      setSelectedOrder(null)
    }, 1500)
  }

  const handleFile = (e, type) => {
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

  const filteredPreAddProds = useMemo(() => {
    if (!preAddSearch.trim()) return []
    return produtos.filter(p => searchMatches(p.nome, preAddSearch) || searchMatches(p.categoria, preAddSearch)).slice(0, 10)
  }, [produtos, preAddSearch])

  const addToPreCart = (p) => {
    const pIdStr = String(p.id)
    setPreAddCartOrder(prev => prev.includes(pIdStr) ? prev : [...prev, pIdStr])
    const precoNum = Number(String(p.preco || 0).replace(',', '.')) || 0
    setPreAddCart(prev => ({
      ...prev,
      [p.id]: {
        id: p.id,
        nome: p.nome,
        preco: precoNum,
        imagem: p.imagem,
        tipo: 'avista',
        qty: ((prev[p.id]?.qty || 0) + 1)
      }
    }))
  }

  const removeFromPreCart = (id) => {
    const idStr = String(id)
    setPreAddCart(prev => {
      if (!prev[id] || prev[id].qty <= 1) {
        const { [id]: _, ...rest } = prev
        setPreAddCartOrder(ord => ord.filter(x => String(x) !== idStr))
        return rest
      }
      return { ...prev, [id]: { ...prev[id], qty: prev[id].qty - 1 } }
    })
  }

  const setPreAddCartQty = (pOrId, val) => {
    const id = typeof pOrId === 'object' ? pOrId.id : pOrId
    const idStr = String(id)
    const num = val === '' ? '' : Math.max(0, parseInt(val, 10) || 0)
    if (num === 0) {
      setPreAddCart(prev => {
        const { [id]: _, ...rest } = prev
        return rest
      })
      setPreAddCartOrder(ord => ord.filter(x => String(x) !== idStr))
      return
    }
    setPreAddCartOrder(prev => prev.includes(idStr) ? prev : [...prev, idStr])
    setPreAddCart(prev => {
      const existing = prev[id]
      if (existing) return { ...prev, [id]: { ...existing, qty: num } }
      const p = typeof pOrId === 'object' ? pOrId : (produtos || []).find(prod => String(prod.id) === idStr) || {}
      const precoNum = Number(String(p.preco || 0).replace(',', '.')) || 0
      return {
        ...prev,
        [id]: {
          id: p.id || id,
          nome: p.nome || 'Produto',
          preco: precoNum,
          imagem: p.imagem,
          tipo: 'avista',
          qty: num
        }
      }
    })
  }

  const confirmPreAdd = () => {
    const newItems = getPreAddCartItemsOrdered()
    if (newItems.length === 0) return
    setEditedPreItems(prev => {
      const copy = [...prev]
      for (const ni of newItems) {
        const existIdx = copy.findIndex(it => String(it.id) === String(ni.id))
        if (existIdx >= 0) {
          copy[existIdx] = {
            ...copy[existIdx],
            qty: (Number(copy[existIdx].qty) || 0) + (Number(ni.qty) || 0)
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

  const changeQty = (idx, delta) => {
    setEditedPreItems(prev => prev.map((item, i) => i === idx ? { ...item, qty: Math.max(0, item.qty + delta) } : item))
  }

  const removeEditedItem = (idx) => {
    setEditedPreItems(prev => prev.filter((_, i) => i !== idx))
  }

  return (
    <div className="admin user-dashboard-wrapper">
      {/* Header Móvel para Cliente */}
      <header className="user-dash-mobile-header">
        <div className="user-dash-mobile-brand">
          <img src="/thsmdistribuidora.webp" alt="THSM" />
          <div>
            <strong className="user-dash-mobile-title">THSM Distribuidora</strong>
            <span className="user-dash-mobile-user">{currentUser?.nome ? `Olá, ${currentUser.nome.split(' ')[0]}` : 'Painel do Cliente'}</span>
          </div>
        </div>
        <button className="user-dash-mobile-back-btn" onClick={onVoltar} title="Voltar para a Loja / Catálogo">
          <i className="fa-solid fa-store"></i>
          <span>Catálogo</span>
        </button>
      </header>

      <aside className="admin-sidebar">
        <div className="admin-logo">
          <img src="/thsmdistribuidora.webp" alt="THSM" style={{ width: '28px', height: '28px', objectFit: 'contain', borderRadius: '4px' }} />
          <div>
            <strong>THSM Distribuidora</strong>
            <span>Cliente</span>
          </div>
        </div>
        <nav className="admin-nav">
          <button className={`admin-nav-item ${tab === 'produtos' ? 'active' : ''}`} onClick={() => setTab('produtos')}>
            <i className="fa-solid fa-box"></i> <span>Produtos</span>
          </button>
          <button className={`admin-nav-item ${tab === 'pedidos' ? 'active' : ''}`} onClick={() => setTab('pedidos')}>
            <i className="fa-solid fa-clipboard-list"></i> <span>Meus Pedidos</span>
          </button>
          <button className={`admin-nav-item ${tab === 'financeiro' ? 'active' : ''}`} onClick={() => setTab('financeiro')}>
            <i className="fa-solid fa-coins"></i> <span>Financeiro</span>
            {pendentes.length > 0 && <span className="admin-badge">{pendentes.length}</span>}
          </button>
          <button className={`admin-nav-item ${tab === 'conta' ? 'active' : ''}`} onClick={initConta}>
            <i className="fa-solid fa-user-gear"></i> <span>Minha Conta</span>
          </button>
        </nav>
        <div className="admin-sidebar-footer">
          <div className="admin-user-card">
            <div className="admin-user-avatar">{currentUser?.nome?.charAt(0)?.toUpperCase() || 'U'}</div>
            <div className="admin-user-info">
              <div className="admin-user-name">{currentUser?.nome || 'Usuário'}</div>
              <div className="admin-user-email">{currentUser?.email || ''}</div>
            </div>
            <button onClick={onVoltar} className="admin-user-back" title="Voltar ao Catálogo">
              <i className="fa-solid fa-arrow-left"></i>
            </button>
          </div>
        </div>
      </aside>

      <main className="admin-content">
        {tab === 'produtos' && (() => {
          const shopItemsCount = Object.values(shopCart).reduce((a, b) => a + (Number(b) || 0), 0)
          const shopTotalAmount = Object.entries(shopCart).reduce((acc, [id, qty]) => {
            const p = produtos.find(x => x.id === id || String(x.id) === String(id))
            return acc + (p ? (Number(p.preco) || 0) * (Number(qty) || 0) : 0)
          }, 0)

          return (
          <div className="admin-section">
            <div className="admin-header-row">
              <div>
                <h1>Produtos</h1>
                <p className="admin-subtitle">Catálogo de produtos</p>
              </div>
              {shopItemsCount > 0 && (
                <button type="button" className="user-shop-top-cart-btn" onClick={() => setShopCartOpen(true)}>
                  <i className="fa-solid fa-bag-shopping"></i>
                  <span>Carrinho ({shopItemsCount})</span>
                  <strong>{formatPreco(shopTotalAmount)}</strong>
                </button>
              )}
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1rem', flexWrap: 'wrap' }}>
              <div className="search-box" style={{ flex: 1, minWidth: 200 }}>
                <i className="fa-solid fa-magnifying-glass"></i>
                <input type="text" placeholder="Buscar produto..." value={prodSearch} onChange={e => setProdSearch(e.target.value)} />
                {prodSearch && <button className="search-clear" onClick={() => setProdSearch('')}><i className="fa-solid fa-xmark"></i></button>}
              </div>
              <select value={prodCategoria} onChange={e => setProdCategoria(e.target.value)} style={{ padding: '0.4rem 0.6rem', borderRadius: 6, border: '1px solid var(--admin-border)', fontSize: '0.82rem', background: 'white' }}>
                <option value="TODOS">Todas as categorias</option>
                {[...new Set(produtos.filter(p => p.categoria).map(p => p.categoria))].sort().map(c => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            {(() => {
              const filtered = produtos.filter(p => {
                if (prodCategoria !== 'TODOS' && p.categoria !== prodCategoria) return false
                if (prodSearch) {
                  return searchMatches(p.nome, prodSearch) || searchMatches(p.categoria, prodSearch) || searchMatches(p.descricao, prodSearch)
                }
                return true
              })
              return filtered.length === 0 ? (
                <div className="empty">
                  <i className="fa-solid fa-box-open"></i>
                  <h3>Nenhum produto encontrado</h3>
                </div>
              ) : (
                <div className="user-shop-grid">
                  {filtered.map((p, idx) => {
                    const q = Number(shopCart[p.id]) || 0
                    const imgSrc = p.imagem || p.foto
                    const outOfStock = p.estoque != null && Number(p.estoque) <= 0
                    const lowStock = p.estoque != null && Number(p.estoque) > 0 && Number(p.estoque) <= 5
                    return (
                      <div className="user-shop-card" key={p.id || idx}>
                        <div className="user-shop-img" onClick={() => { setShopSelectedProd(p); setShopModalQty(q > 0 ? q : 1) }}>
                          {imgSrc && !shopImgErrors[p.id] ? (
                            <img src={formatImageUrl(imgSrc)} alt={p.nome} loading="lazy" onError={() => handleShopImgError(p.id)} />
                          ) : (
                            <div className="user-shop-img-fallback"><i className="fa-solid fa-image"></i></div>
                          )}
                          <div className="user-shop-badges">
                            {outOfStock ? (
                              <span className="shop-badge out">Indisponível</span>
                            ) : lowStock ? (
                              <span className="shop-badge low">Últimas {p.estoque}</span>
                            ) : (
                              <span className="shop-badge in">Disponível</span>
                            )}
                            {p.semDevolucao && <span className="shop-badge nodev">SEM DEVOLUÇÃO</span>}
                          </div>
                          {p.categoria && <span className="user-shop-cat-tag">{p.categoria}</span>}
                        </div>
                        <div className="user-shop-card-body">
                          <h4 className="card-name" onClick={() => { setShopSelectedProd(p); setShopModalQty(q > 0 ? q : 1) }}>{p.nome}</h4>
                          <div className="card-price">{formatPreco(p.preco)}</div>
                          <div className="card-actions">
                            {q > 0 ? (
                              <div className="qty-control">
                                <button type="button" onClick={() => updateShopQty(p, q - 1)} title="Diminuir"><i className="fa-solid fa-minus"></i></button>
                                <input
                                  type="number"
                                  min="1"
                                  max={Number(p.estoque) > 0 ? Number(p.estoque) : 9999}
                                  value={q}
                                  onChange={e => {
                                    const val = e.target.value
                                    if (val === '') {
                                      setShopCart(prev => ({ ...prev, [p.id]: '' }))
                                      return
                                    }
                                    updateShopQty(p, val)
                                  }}
                                  onBlur={e => {
                                    if (!e.target.value || parseInt(e.target.value, 10) <= 0) {
                                      updateShopQty(p, 0)
                                    }
                                  }}
                                  aria-label="Quantidade"
                                />
                                <button
                                  type="button"
                                  onClick={() => updateShopQty(p, q + 1)}
                                  disabled={Number(p.estoque) > 0 && q >= Number(p.estoque)}
                                  title="Aumentar"
                                >
                                  <i className="fa-solid fa-plus"></i>
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                className="btn-add-cart"
                                onClick={() => updateShopQty(p, 1)}
                                disabled={outOfStock}
                              >
                                <i className="fa-solid fa-plus"></i> {outOfStock ? 'Indisponível' : 'Adicionar'}
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )
            })()}
            {shopItemsCount > 0 && (
              <div className="user-shop-cart-bar">
                <div className="cart-info" onClick={() => setShopCartOpen(true)} style={{ cursor: 'pointer' }}>
                  <span className="cart-count"><i className="fa-solid fa-bag-shopping"></i> {shopItemsCount} {shopItemsCount === 1 ? 'item' : 'itens'}</span>
                  <span className="cart-total">{formatPreco(shopTotalAmount)}</span>
                </div>
                <div className="user-shop-cart-bar-actions">
                  <button type="button" className="btn-open-cart" onClick={() => setShopCartOpen(true)}>
                    <i className="fa-solid fa-receipt"></i> Ver Comanda
                  </button>
                  <button type="button" className="btn-checkout" onClick={handleShopCheckout} disabled={checkoutLoading}>
                    {checkoutLoading ? 'Enviando...' : 'Finalizar'} <i className="fa-solid fa-arrow-right"></i>
                  </button>
                </div>
              </div>
            )}

            {/* Modal de Detalhe do Produto */}
            {shopSelectedProd && (
              <div className="admin-overlay" onClick={() => setShopSelectedProd(null)}>
                <div className="admin-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '460px' }}>
                  <div className="admin-modal-header">
                    <h3><i className="fa-solid fa-box"></i> {shopSelectedProd.categoria || 'Produto'}</h3>
                    <button className="admin-modal-close" onClick={() => setShopSelectedProd(null)}><i className="fa-solid fa-xmark"></i></button>
                  </div>
                  <div className="admin-modal-body">
                    <div className="user-shop-modal-img">
                      {(shopSelectedProd.imagem || shopSelectedProd.foto) && !shopImgErrors[shopSelectedProd.id] ? (
                        <img src={formatImageUrl(shopSelectedProd.imagem || shopSelectedProd.foto)} alt={shopSelectedProd.nome} onError={() => handleShopImgError(shopSelectedProd.id)} />
                      ) : (
                        <div className="user-shop-img-fallback"><i className="fa-solid fa-image"></i></div>
                      )}
                    </div>
                    <h3 style={{ margin: '0.75rem 0 0.25rem', fontSize: '1.1rem', color: '#0f172a' }}>{shopSelectedProd.nome}</h3>
                    {shopSelectedProd.descricao && (
                      <p style={{ fontSize: '0.84rem', color: '#64748b', margin: '0 0 0.75rem', lineHeight: 1.4 }}>{shopSelectedProd.descricao}</p>
                    )}
                    <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#2563eb', marginBottom: '1rem' }}>
                      {formatPreco(shopSelectedProd.preco)}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.6rem 0.85rem', background: '#f8fafc', borderRadius: 10, border: '1px solid #e2e8f0', marginBottom: '1rem' }}>
                      <span style={{ fontWeight: 600, fontSize: '0.88rem' }}>Quantidade:</span>
                      <div className="qty-control" style={{ width: 'auto', minWidth: 130 }}>
                        <button type="button" onClick={() => setShopModalQty(prev => Math.max(1, (parseInt(prev, 10) || 1) - 1))}><i className="fa-solid fa-minus"></i></button>
                        <input
                          type="number"
                          min="1"
                          max={Number(shopSelectedProd.estoque) > 0 ? Number(shopSelectedProd.estoque) : 9999}
                          value={shopModalQty}
                          onChange={e => {
                            const v = e.target.value
                            if (v === '') { setShopModalQty(''); return }
                            const n = parseInt(v, 10) || 1
                            const maxStock = Number(shopSelectedProd.estoque) > 0 ? Number(shopSelectedProd.estoque) : Infinity
                            setShopModalQty(Math.min(n, maxStock))
                          }}
                          onBlur={() => { if (!shopModalQty || parseInt(shopModalQty, 10) <= 0) setShopModalQty(1) }}
                        />
                        <button
                          type="button"
                          onClick={() => setShopModalQty(prev => {
                            const cur = parseInt(prev, 10) || 1
                            const maxStock = Number(shopSelectedProd.estoque) > 0 ? Number(shopSelectedProd.estoque) : Infinity
                            return Math.min(cur + 1, maxStock)
                          })}
                        ><i className="fa-solid fa-plus"></i></button>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn-add-cart"
                      disabled={shopSelectedProd.estoque != null && Number(shopSelectedProd.estoque) <= 0}
                      onClick={() => {
                        updateShopQty(shopSelectedProd, parseInt(shopModalQty, 10) || 1)
                        setShopSelectedProd(null)
                      }}
                    >
                      <i className="fa-solid fa-bag-shopping"></i> Adicionar ao Carrinho ({formatPreco((Number(shopSelectedProd.preco) || 0) * (parseInt(shopModalQty, 10) || 1))})
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Drawer / Modal da Comanda (Carrinho) */}
            {shopCartOpen && (
              <div className="admin-overlay" onClick={() => setShopCartOpen(false)}>
                <div className="admin-modal admin-modal-lg user-shop-cart-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '540px' }}>
                  <div className="admin-modal-header">
                    <h3><i className="fa-solid fa-bag-shopping"></i> Minha Comanda ({shopItemsCount} {shopItemsCount === 1 ? 'item' : 'itens'})</h3>
                    <button className="admin-modal-close" onClick={() => setShopCartOpen(false)}><i className="fa-solid fa-xmark"></i></button>
                  </div>
                  <div className="admin-modal-body" style={{ maxHeight: '65vh', overflowY: 'auto' }}>
                    {shopItemsCount === 0 ? (
                      <div className="empty" style={{ padding: '2rem 1rem' }}>
                        <i className="fa-solid fa-cart-plus"></i>
                        <h3>Seu carrinho está vazio</h3>
                        <p>Adicione produtos do catálogo para montar sua comanda.</p>
                      </div>
                    ) : (
                      <div className="user-shop-cart-list">
                        {Object.entries(shopCart).map(([id, qty]) => {
                          const p = produtos.find(x => String(x.id) === String(id))
                          const q = Number(qty) || 0
                          if (!p || q <= 0) return null
                          const imgSrc = p.imagem || p.foto
                          return (
                            <div className="user-shop-cart-row" key={id}>
                              <div className="user-shop-cart-thumb">
                                {imgSrc && !shopImgErrors[p.id] ? (
                                  <img src={formatImageUrl(imgSrc)} alt={p.nome} onError={() => handleShopImgError(p.id)} />
                                ) : (
                                  <div className="user-shop-img-fallback"><i className="fa-solid fa-image"></i></div>
                                )}
                              </div>
                              <div className="user-shop-cart-info">
                                <div className="user-shop-cart-name">{p.nome}</div>
                                <div className="user-shop-cart-unit">{formatPreco(p.preco)} un.</div>
                              </div>
                              <div className="qty-control user-shop-cart-qty">
                                <button type="button" onClick={() => updateShopQty(p, q - 1)}><i className="fa-solid fa-minus"></i></button>
                                <input
                                  type="number"
                                  min="1"
                                  max={Number(p.estoque) > 0 ? Number(p.estoque) : 9999}
                                  value={q}
                                  onChange={e => updateShopQty(p, e.target.value)}
                                />
                                <button
                                  type="button"
                                  onClick={() => updateShopQty(p, q + 1)}
                                  disabled={Number(p.estoque) > 0 && q >= Number(p.estoque)}
                                ><i className="fa-solid fa-plus"></i></button>
                              </div>
                              <div className="user-shop-cart-subtotal">{formatPreco((Number(p.preco) || 0) * q)}</div>
                              <button type="button" className="user-shop-cart-remove" onClick={() => updateShopQty(p, 0)} title="Remover item">
                                <i className="fa-solid fa-trash-can"></i>
                              </button>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                  {shopItemsCount > 0 && (
                    <div className="user-shop-cart-modal-footer">
                      <div className="user-shop-cart-summary">
                        <span>Total da Comanda</span>
                        <strong>{formatPreco(shopTotalAmount)}</strong>
                      </div>
                      <div className="user-shop-cart-footer-btns">
                        <button
                          type="button"
                          className="admin-btn admin-btn-sec"
                          onClick={() => { if (confirm('Limpar todos os itens do carrinho?')) setShopCart({}) }}
                        >
                          <i className="fa-solid fa-trash"></i> Limpar
                        </button>
                        <button
                          type="button"
                          className="btn-checkout"
                          onClick={handleShopCheckout}
                          disabled={checkoutLoading}
                          style={{ flex: 1 }}
                        >
                          {checkoutLoading ? 'Processando...' : 'Finalizar Pedido'} <i className="fa-solid fa-check"></i>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
          )
        })()}

        {tab === 'pedidos' && (
          <div className="admin-section">
            <div className="admin-header-row">
              <div>
                <h1>Meus Pedidos</h1>
                <p className="admin-subtitle">Acompanhe todos os seus pedidos</p>
              </div>
            </div>
            {orderAccessMsg && (
              <div style={{ background: '#fef2f2', color: '#b91c1c', border: '1px solid #fecaca', borderRadius: '10px', padding: '0.75rem 1rem', marginBottom: '0.9rem', fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <i className="fa-solid fa-triangle-exclamation"></i>
                <div style={{ flex: 1 }}>{orderAccessMsg}</div>
                <button onClick={() => setOrderAccessMsg('')} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#b91c1c', fontSize: '1rem' }}><i className="fa-solid fa-xmark"></i></button>
              </div>
            )}
            <div className="admin-cards">
              <div className="admin-card card-blue">
                <i className="fa-solid fa-shopping-bag"></i>
                <div>
                  <strong>{orderCounts.todos}</strong>
                  <span>Total de Pedidos</span>
                </div>
              </div>
              <div className="admin-card card-yellow">
                <i className="fa-solid fa-wallet"></i>
                <div>
                  <strong>{orderCounts.emAberto}</strong>
                  <span>Valor em Aberto</span>
                </div>
              </div>
              <div className="admin-card card-yellow">
                <i className="fa-solid fa-hourglass-half"></i>
                <div>
                  <strong>{orderCounts.pendentes}</strong>
                  <span>Pendentes</span>
                </div>
              </div>
              <div className="admin-card card-green">
                <i className="fa-solid fa-check-circle"></i>
                <div>
                  <strong>{orderCounts.entregues + orderCounts.concluidos}</strong>
                  <span>Finalizados</span>
                </div>
              </div>
            </div>

            {/* Abas de Status dos Pedidos */}
            <div className="admin-tabs" style={{ marginBottom: '0.85rem' }}>
              {[
                { id: 'todos', label: 'Todos', count: orderCounts.todos },
                { id: 'emAberto', label: 'Valor em Aberto', count: orderCounts.emAberto },
                { id: 'pendente', label: 'Pendentes', count: orderCounts.pendentes },
                { id: 'entregue', label: 'Entregues', count: orderCounts.entregues },
                { id: 'concluido', label: 'Concluídos', count: orderCounts.concluidos },
              ].map(t => (
                <button
                  key={t.id}
                  className={`admin-tab ${orderStatusFilter === t.id ? 'active' : ''}`}
                  onClick={() => setOrderStatusFilter(t.id)}
                >
                  {t.label} {t.count > 0 && <span className="tab-count">{t.count}</span>}
                </button>
              ))}
            </div>

            {/* Filtros de Busca, Datas e Ordenação */}
            <div style={{ display: 'flex', gap: '0.65rem', marginBottom: '0.95rem', alignItems: 'center', flexWrap: 'wrap' }}>
              <div className="admin-search-prod" style={{ flex: 1, minWidth: '160px' }}>
                <i className="fa-solid fa-search"></i>
                <input
                  type="text"
                  placeholder="Buscar por produto ou nº do pedido..."
                  value={orderSearch}
                  onChange={e => setOrderSearch(e.target.value)}
                  style={{ width: '100%' }}
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.78rem', color: 'var(--admin-text-sec)' }}>
                <span>Data:</span>
                <input
                  type="date"
                  value={orderDateStart}
                  onChange={e => setOrderDateStart(e.target.value)}
                  style={{ padding: '0.35rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.78rem', maxWidth: '120px' }}
                />
                <span>—</span>
                <input
                  type="date"
                  value={orderDateEnd}
                  onChange={e => setOrderDateEnd(e.target.value)}
                  style={{ padding: '0.35rem 0.5rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.78rem', maxWidth: '120px' }}
                />
              </div>
              <select
                value={orderSortBy}
                onChange={e => setOrderSortBy(e.target.value)}
                style={{ padding: '0.4rem 0.6rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.78rem', background: '#fff', color: '#1e293b', fontWeight: 600 }}
              >
                <option value="recentes">Mais recentes</option>
                <option value="antigos">Mais antigos</option>
                <option value="maior-valor">Maior valor</option>
                <option value="menor-valor">Menor valor</option>
              </select>
              {(orderSearch || orderDateStart || orderDateEnd || orderStatusFilter !== 'todos' || orderSortBy !== 'recentes') && (
                <button
                  className="admin-btn admin-btn-sec"
                  style={{ fontSize: '0.75rem', padding: '0.35rem 0.6rem' }}
                  onClick={() => { setOrderSearch(''); setOrderDateStart(''); setOrderDateEnd(''); setOrderStatusFilter('todos'); setOrderSortBy('recentes') }}
                >
                  <i className="fa-solid fa-xmark"></i> Limpar
                </button>
              )}
            </div>

            {(() => {
              let list = userOrders.filter(o => {
                if (orderStatusFilter === 'emAberto') {
                  if (!(Number(o.valorEmAberto) > 0 || o.status === 'calote-parcial')) return false
                } else if (orderStatusFilter === 'pendente') {
                  if (o.status !== 'pendente' && o.status !== 'pre-pedido') return false
                } else if (orderStatusFilter === 'entregue') {
                  if (o.status !== 'entregue') return false
                } else if (orderStatusFilter === 'concluido') {
                  if (o.status !== 'concluido') return false
                }
                if (orderDateStart && o.date < orderDateStart) return false
                if (orderDateEnd && o.date > orderDateEnd) return false
                if (orderSearch) {
                  const matchItem = (o.items || []).some(i => searchMatches(i?.nome, orderSearch) || searchMatches(i?.displayName, orderSearch))
                  const orderIdStr = String(o.id ?? '')
                  const cleanSearch = orderSearch.trim().replace(/^(pedido|ped|n[º°\.]?|num|numero|#)\s*/i, '').toLowerCase()
                  const matchId = (
                    orderIdStr.toLowerCase().includes(cleanSearch) ||
                    orderIdStr.slice(-6).toLowerCase().includes(cleanSearch) ||
                    searchMatches(o.id, orderSearch)
                  )
                  if (!matchItem && !matchId) return false
                }
                return true
              })

              if (orderSortBy === 'recentes') {
                list.sort((a, b) => new Date(b.created_at || b.createdAt || b.date || 0) - new Date(a.created_at || a.createdAt || a.date || 0))
              } else if (orderSortBy === 'antigos') {
                list.sort((a, b) => new Date(a.created_at || a.createdAt || a.date || 0) - new Date(b.created_at || b.createdAt || b.date || 0))
              } else if (orderSortBy === 'maior-valor') {
                list.sort((a, b) => (Number(b.total) || 0) - (Number(a.total) || 0))
              } else if (orderSortBy === 'menor-valor') {
                list.sort((a, b) => (Number(a.total) || 0) - (Number(b.total) || 0))
              }

              return list.length === 0 ? (
                <div className="empty">
                  <i className="fa-solid fa-box-open"></i>
                  <h3>{userOrders.length === 0 ? 'Nenhum pedido encontrado' : 'Nenhum pedido com esses filtros'}</h3>
                  <p>{userOrders.length === 0 ? 'Você ainda não realizou nenhum pedido.' : 'Tente limpar os filtros para ver mais resultados.'}</p>
                </div>
              ) : (
                <div className="dash-orders-list">
                  {list.map(o => {
                    const stInfo = getUserOrderStatusInfo(o.status)
                    const totalPieces = (o.items || []).reduce((s, i) => s + (Number(i.qty) || 0), 0)
                    const itemsList = o.items || []
                    const dueInfo = o.vencimento ? getDueStatus(o.vencimento, o.pagoEm || o.paidDate || o.dataPagamento, o.status === 'concluido' ? 'pago' : 'pendente') : null

                    return (
                      <div key={o.id} className="dash-order-card">
                        {/* Cabeçalho do Card */}
                        <div className="dash-order-card-header">
                          <div className="dash-order-card-id-box">
                            <div className="dash-order-icon">
                              <i className="fa-solid fa-receipt"></i>
                            </div>
                            <div className="dash-order-id-info">
                              <span className="dash-order-num">Pedido #{String(o.id).slice(-6)}</span>
                              <span className="dash-order-date">
                                <i className="fa-regular fa-calendar"></i> {formatDate(o.date)}
                              </span>
                            </div>
                          </div>
                          <span className={`status-tag ${stInfo.className}`}>{stInfo.label}</span>
                        </div>

                        {/* Linha de Datas e Forma de Pagamento */}
                        <div className="dash-order-dates-row">
                          <div className="dash-order-date-item">
                            <span className="dash-date-label">Pagamento</span>
                            <span className="dash-date-value">
                              <i className="fa-solid fa-credit-card" style={{ fontSize: '0.75rem', color: '#64748b' }}></i>
                              {o.pagamento === 'avista' ? 'À Vista' : o.pagamento === 'aprazo' ? 'A Prazo' : 'Misto'}
                            </span>
                          </div>
                          {o.vencimento && (
                            <div className="dash-order-date-item">
                              <span className="dash-date-label">Vencimento</span>
                              <span className={`dash-date-value ${dueInfo?.type === 'overdue' ? 'date-overdue' : dueInfo?.type === 'today' ? 'date-alert' : ''}`}>
                                <i className="fa-solid fa-clock" style={{ fontSize: '0.75rem' }}></i>
                                {formatDate(o.vencimento)}
                              </span>
                            </div>
                          )}
                          {(o.pagoEm || o.paidDate || o.dataPagamento) && (
                            <div className="dash-order-date-item">
                              <span className="dash-date-label">Data Pagamento</span>
                              <span className="dash-date-value date-paid">
                                <i className="fa-solid fa-circle-check" style={{ fontSize: '0.75rem' }}></i>
                                {formatDate(o.pagoEm || o.paidDate || o.dataPagamento)}
                              </span>
                            </div>
                          )}
                        </div>

                        {/* Alerta de Saldo em Aberto se houver */}
                        {Number(o.valorEmAberto) > 0 && (
                          <div className="dash-order-alert-box">
                            <div className="dash-alert-left">
                              <i className="fa-solid fa-circle-info"></i>
                              <div>
                                <strong>Valor em Aberto</strong>
                                <span>{o.vencimento ? `Vencimento: ${formatDate(o.vencimento)}` : 'Aguardando acerto'}</span>
                              </div>
                            </div>
                            <div className="dash-alert-amount">{formatPreco(o.valorEmAberto)}</div>
                          </div>
                        )}

                        {/* Prévia dos itens da comanda */}
                        <div className="dash-order-items-preview">
                          <div className="dash-items-badge">
                            <i className="fa-solid fa-box-open" style={{ color: '#2563eb' }}></i>
                            <span>{totalPieces} {totalPieces === 1 ? 'peça' : 'peças'} ({itemsList.length} {itemsList.length === 1 ? 'item' : 'itens'})</span>
                          </div>
                          <p className="dash-items-summary">
                            {itemsList.slice(0, 3).map(i => `${i.qty || 1}x ${sanitizeUserFacingText(i.nome || i.displayName || 'Item')}`).join(', ')}
                            {itemsList.length > 3 && ` e mais ${itemsList.length - 3} itens`}
                          </p>
                        </div>

                        {/* Rodapé com Total e Ação de Ver Comanda */}
                        <div className="dash-order-card-footer">
                          <div className="dash-order-total-box">
                            <span className="dash-total-label">Total do Pedido</span>
                            <span className="dash-total-val">{formatPreco(o.total)}</span>
                          </div>
                          <div className="dash-order-actions">
                            {o.status === 'pre-pedido' && (
                              <button
                                type="button"
                                className="dash-btn-edit-order"
                                title="Editar Comanda"
                                onClick={() => {
                                  setSelectedOrder(o)
                                  setEditedPreItems((Array.isArray(o.items) && o.items.length > 0 ? o.items : (o.itens || [])).map(i => ({ ...i })))
                                  setEditPreOrder(true)
                                }}
                              >
                                <i className="fa-solid fa-pen"></i> Editar
                              </button>
                            )}
                            <button
                              type="button"
                              className="dash-btn-view-order"
                              title="Ver Comanda Completa"
                              onClick={() => setSelectedOrder(o)}
                            >
                              <i className="fa-solid fa-file-invoice"></i> Ver Comanda
                            </button>
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )
            })()}
          </div>
        )}

        {tab === 'financeiro' && (
          <div className="admin-section">
            <div className="admin-header-row">
              <div>
                <h1>Financeiro</h1>
                <p className="admin-subtitle">Gerencie suas contas a prazo</p>
              </div>
            </div>
            <div className="admin-cards">
              <div className="admin-card card-yellow">
                <i className="fa-solid fa-clock"></i>
                <div>
                  <strong>{formatPreco(pendentesTotal)}</strong>
                  <span>A Pagar</span>
                </div>
              </div>
              <div className="admin-card card-red">
                <i className="fa-solid fa-calendar-xmark"></i>
                <div>
                  <strong>{formatPreco(atrasadosTotal)}</strong>
                  <span>Vencidas</span>
                </div>
              </div>
              <div className="admin-card card-green">
                <i className="fa-solid fa-check-circle"></i>
                <div>
                  <strong>{formatPreco(userFinancial.filter(f => f.status === 'pago').reduce((s, f) => s + f.value, 0))}</strong>
                  <span>Pago</span>
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.85rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <div className="search-box" style={{ flex: 1, minWidth: 160 }}>
                <i className="fa-solid fa-magnifying-glass"></i>
                <input type="text" placeholder="Buscar por pedido ou item..." value={finSearch} onChange={e => setFinSearch(e.target.value)} />
                {finSearch && <button className="search-clear" onClick={() => setFinSearch('')}><i className="fa-solid fa-xmark"></i></button>}
              </div>
              <input type="date" value={finDateStart} onChange={e => setFinDateStart(e.target.value)} style={{ padding: '0.4rem 0.5rem', borderRadius: 6, border: '1px solid var(--border)', fontSize: '0.78rem' }} title="Data início" />
              <input type="date" value={finDateEnd} onChange={e => setFinDateEnd(e.target.value)} style={{ padding: '0.4rem 0.5rem', borderRadius: 6, border: '1px solid var(--border)', fontSize: '0.78rem' }} title="Data fim" />
              {(finSearch || finDateStart || finDateEnd || finFilter !== 'todas') && (
                <button
                  className="admin-btn admin-btn-sec"
                  style={{ fontSize: '0.75rem', padding: '0.35rem 0.6rem' }}
                  onClick={() => { setFinSearch(''); setFinDateStart(''); setFinDateEnd(''); setFinFilter('todas') }}
                >
                  <i className="fa-solid fa-xmark"></i> Limpar
                </button>
              )}
            </div>
            <div className="admin-tabs" style={{ marginBottom: '0.85rem' }}>
              {[
                { id: 'todas', label: 'Todas', count: finCounts.todas },
                { id: 'pendente', label: 'Pendentes', count: finCounts.pendente },
                { id: 'atrasado', label: 'Vencidas', count: finCounts.atrasado },
                { id: 'pago', label: 'Pagas', count: finCounts.pago },
              ].map(t => (
                <button key={t.id} className={`admin-tab ${finFilter === t.id ? 'active' : ''}`} onClick={() => setFinFilter(t.id)}>
                  {t.label} {t.count > 0 && <span className="tab-count">{t.count}</span>}
                </button>
              ))}
            </div>
            {(() => {
              let filtered = userFinancialOrders.filter(g => {
                const st = g.dueInfo
                if (finFilter === 'pendente') {
                  if (st.type === 'paid' || st.type === 'overdue') return false
                } else if (finFilter === 'atrasado') {
                  if (st.type !== 'overdue') return false
                } else if (finFilter === 'pago') {
                  if (st.type !== 'paid') return false
                }
                if (finSearch.trim()) {
                  const q = finSearch.trim().replace(/^#/, '')
                  const matchOrderId = String(g.orderId).toLowerCase().includes(q.toLowerCase())
                  const matchItem = g.records.some(r => searchMatches(sanitizeUserFacingText(r.itemName), finSearch))
                  if (!matchOrderId && !matchItem) return false
                }
                if (finDateStart && (!g.dueDate || g.dueDate < finDateStart)) return false
                if (finDateEnd && (!g.dueDate || g.dueDate > finDateEnd)) return false
                return true
              })

              return filtered.length === 0 ? (
                <div className="empty">
                  <i className="fa-solid fa-coins"></i>
                  <h3>Nenhum registro financeiro</h3>
                  <p>Você não possui contas com esses filtros.</p>
                </div>
              ) : (
                <div className="dash-fin-list">
                  {filtered.map(g => {
                    const dueInfo = g.dueInfo
                    const isOverdue = dueInfo.type === 'overdue'
                    const isPaid = dueInfo.type === 'paid'
                    const order = g.order

                    return (
                      <div
                        key={g.orderId}
                        className={`dash-fin-card ${isOverdue ? 'fin-card-overdue' : isPaid ? 'fin-card-paid' : 'fin-card-pending'}`}
                      >
                        {/* Header do Card Financeiro */}
                        <div className="dash-fin-card-header">
                          <div className="dash-fin-id-box">
                            <i className={isPaid ? 'fa-solid fa-circle-check' : 'fa-solid fa-clock'}></i>
                            <div className="dash-fin-info">
                              <span className="dash-fin-item-name">Pedido #{String(g.orderId).slice(-6)}</span>
                              <span className="dash-fin-order-ref">
                                {g.records.length} {g.records.length === 1 ? 'item' : 'itens'} &middot; {g.totalQty} {g.totalQty === 1 ? 'peça' : 'peças'}
                                {order?.date ? ` · ${formatDate(order.date)}` : ''}
                              </span>
                            </div>
                          </div>
                          <span className={`status-tag ${isPaid ? 'status-pago' : isOverdue ? 'status-atrasado' : 'status-pendente'}`}>
                            {isPaid ? 'Pago' : isOverdue ? 'Vencida' : 'Pendente'}
                          </span>
                        </div>

                        {/* Itens agrupados do pedido */}
                        <div className="dash-fin-items">
                          {g.records.map(r => (
                            <div key={r.id} className="dash-fin-item-row">
                              <span className="dash-fin-item-label">
                                {sanitizeUserFacingText(r.itemName)} ({r.qty}x)
                              </span>
                              <span className="dash-fin-item-val">
                                {formatPreco(r.value)}
                              </span>
                            </div>
                          ))}
                        </div>

                        {/* Corpo com Valor e Prazos Claros */}
                        <div className="dash-fin-body">
                          <div className="dash-fin-amount-box">
                            <span className="dash-fin-amount-label">{isPaid ? 'Valor Pago' : 'Valor a Pagar'}</span>
                            <span className="dash-fin-amount">{formatPreco(isPaid ? g.totalValue : g.pendingValue)}</span>
                          </div>
                          <div className="dash-fin-dates-box">
                            <span className="dash-fin-date-row">
                              Vencimento: <strong className={isOverdue ? 'text-danger' : ''}>{g.dueDate ? formatDate(g.dueDate) : '-'}</strong>
                            </span>
                            <span className={`dash-fin-days-row ${isPaid ? 'days-ok' : isOverdue ? 'days-overdue' : dueInfo.type === 'today' ? 'days-today' : 'days-future'}`}>
                              {dueInfo.label}
                            </span>
                          </div>
                        </div>

                        {/* Ações do Card */}
                        {order && (
                          <div className="dash-fin-footer">
                            <button
                              type="button"
                              className="dash-btn-fin-order"
                              title="Ver Comanda"
                              onClick={() => setSelectedOrder(order)}
                            >
                              <i className="fa-solid fa-file-invoice"></i> Ver Pedido
                            </button>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )
            })()}
          </div>
        )}
      </main>

      {/* ORDER DETAIL MODAL */}
      {selectedOrder && (
        <div className="admin-overlay">
          <div className="admin-modal admin-modal-lg" onClick={e => e.stopPropagation()} style={{ maxWidth: '650px' }}>
            <div className="admin-modal-header">
              <h3><i className="fa-solid fa-receipt"></i> Pedido #{selectedOrder.id.toString().slice(-6)}</h3>
              <button className="admin-modal-close" onClick={() => setSelectedOrder(null)}><i className="fa-solid fa-xmark"></i></button>
            </div>
            <div className="admin-modal-body" style={{ maxHeight: '70vh', overflowY: 'auto' }}>
              {(() => {
                const order = selectedOrder
                const orderFin = financial.filter(f => f.orderId === order.id)
                return (
                  <>
                    <div className="detail-section">
                      <h4>Informações</h4>
                      <p><strong>Data:</strong> {formatDate(order.date)}</p>
                      <p><strong>Status:</strong> {(() => {
                        const stInfo = getUserOrderStatusInfo(order.status)
                        return <span className={`status-tag ${stInfo.className}`}>{stInfo.label}</span>
                      })()}</p>
                      {order.customer?.endereco?.cidade && (
                        <p><strong>Cidade:</strong> {order.customer.endereco.cidade} / {order.customer.endereco.estado}</p>
                      )}
                    </div>

                    <div className="detail-section">
                      <h4><i className="fa-solid fa-box"></i> Itens ({order.items.reduce((s, i) => s + (Number(i.qty) || 0), 0)} peças no total)</h4>
                      {order.items.map((i, idx) => (
                        <div key={idx} className="review-item">
                          <span className="review-item-name">{i.nome} <span className="review-item-qty">({i.qty}x)</span></span>
                          <div className="review-item-right">
                            <span className="review-item-price">{formatPreco(i.preco * i.qty)}</span>
                            <span className={`review-item-tag ${i.tipo}`}>{i.tipo === 'avista' ? 'À Vista' : 'A Prazo'}</span>
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="detail-section">
                      <h4><i className="fa-solid fa-credit-card"></i> Pagamento</h4>
                      <p>{order.pagamento === 'avista' ? 'À Vista' : order.pagamento === 'aprazo' ? 'A Prazo' : 'Misto'}</p>
                      {order.pagamento !== 'avista' && (
                        <div style={{ marginTop: '0.35rem' }}>
                          <p><strong>Total à vista:</strong> {formatPreco(order.totalAvista || 0)}</p>
                          <p><strong>Total a prazo:</strong> {formatPreco(order.totalAprazo || 0)}</p>
                        </div>
                      )}
                    </div>

                    {orderFin.length > 0 && (
                      <div className="detail-section">
                        <h4><i className="fa-solid fa-calendar"></i> Contas a Prazo</h4>
                        {orderFin.map(f => {
                          const dueInfo = getDueStatus(f.dueDate, f.paidDate, f.status)
                          const overdue = dueInfo.type === 'overdue'
                          return (
                            <div key={f.id} className="detail-item" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: '4px' }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%' }}>
                                <span className="detail-item-name">{sanitizeUserFacingText(f.itemName)} ({f.qty}x)</span>
                                <span className="detail-item-qty"><strong>{formatPreco(f.value)}</strong></span>
                              </div>
                              <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', fontSize: '0.78rem' }}>
                                <span style={{ color: overdue ? 'var(--danger)' : 'var(--text-muted)' }}>
                                  {overdue ? 'Venceu: ' : 'Vence: '}{formatDate(f.dueDate)}
                                  {f.status === 'pendente' && f.dueDate && (
                                    <span style={{ color: overdue ? 'var(--danger)' : 'var(--text-muted)', fontWeight: overdue ? 700 : 400 }}>
                                      {' '}({dueInfo.label})
                                    </span>
                                  )}
                                </span>
                                <span className={`status-tag ${f.status === 'pago' ? 'status-pago' : overdue ? 'status-atrasado' : 'status-pendente'}`}>
                                  {f.status === 'pago' ? 'Pago' : overdue ? 'Vencida' : 'Pendente'}
                                </span>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}

                    <div className="detail-section">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '1rem' }}>
                        <span style={{ fontWeight: 600 }}>Total</span>
                        <span style={{ fontWeight: 800, color: 'var(--accent)' }}>{formatPreco(order.total)}</span>
                      </div>
                    </div>

                    {order.status === 'entregue' && order.returnedItems?.length > 0 && (
                      <div className="detail-section">
                        <h4 style={{ color: 'var(--danger)' }}><i className="fa-solid fa-rotate-left"></i> Itens Devolvidos</h4>
                        {order.returnedItems.map((i, idx) => (
                          <div key={idx} className="review-item">
                            <span className="review-item-name">{i.nome} <span className="review-item-qty">({i.returnedQty}x)</span></span>
                            <div className="review-item-right">
                              <span className="review-item-price">{formatPreco(i.preco * i.returnedQty)}</span>
                              <span className="review-item-tag" style={{ background: '#fef2f2', color: 'var(--danger)' }}>Devolvido</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {order.status === 'entregue' && (order.identityPhoto || order.addressProof) && (
                      <div className="detail-section">
                        <h4><i className="fa-solid fa-file"></i> Documentos</h4>
                        {order.identityPhoto && (
                          <div style={{ marginBottom: '0.5rem' }}>
                            <p style={{ fontSize: '0.78rem', fontWeight: 600, marginBottom: '0.25rem' }}>Identidade</p>
                            <img src={order.identityPhoto} alt="Identidade" style={{ maxWidth: '180px', borderRadius: '6px', border: '1px solid var(--admin-border)', cursor: 'pointer' }} onClick={() => window.open(order.identityPhoto, '_blank')} />
                          </div>
                        )}
                        {order.addressProof && (
                          <div>
                            <p style={{ fontSize: '0.78rem', fontWeight: 600, marginBottom: '0.25rem' }}>Comprovante de Endereço</p>
                            <img src={order.addressProof} alt="Comprovante" style={{ maxWidth: '180px', borderRadius: '6px', border: '1px solid var(--admin-border)', cursor: 'pointer' }} onClick={() => window.open(order.addressProof, '_blank')} />
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )
              })()}

              <div className="modal-actions" style={{ marginTop: '1rem' }}>
                {selectedOrder.status === 'pre-pedido' && (
                  <button className="admin-btn" style={{ background: '#f59e0b', color: 'white', borderColor: '#f59e0b' }}
                    onClick={() => { setEditedPreItems(selectedOrder.items.map(i => ({ ...i }))); setEditPreOrder(true) }}>
                    <i className="fa-solid fa-pen"></i> Editar Comanda
                  </button>
                )}
                {(selectedOrder.status === 'em-andamento' || selectedOrder.status === 'confirmado') && (
                  <button className="admin-btn" style={{ background: '#8b5cf6', color: 'white', borderColor: '#8b5cf6' }}
                    onClick={() => setShowComanda(selectedOrder)}>
                    <i className="fa-solid fa-receipt"></i> Visualizar Comanda
                  </button>
                )}
                {selectedOrder.status === 'em-rota' && (
                  <button className="admin-btn" style={{ background: 'var(--accent)', color: 'white', borderColor: 'var(--accent)' }}
                    onClick={() => { setShowUserDelivery(selectedOrder); setUserReturnQtys({}); setUserPayQtys({}); setIdentityPreview(''); setAddressPreview('') }}>
                    <i className="fa-solid fa-rotate-left"></i> Registrar Pagamento / Devolução
                  </button>
                )}
                {selectedOrder.status === 'entregue' && !selectedOrder.customerConfirmed && (
                  <button className="admin-btn" style={{ background: 'var(--success)', color: 'white', borderColor: 'var(--success)' }}
                    onClick={() => {
                      if (confirm('Confirma que recebeu todos os itens deste pedido?')) {
                        const updatedOrders = allOrders.map(o => o.id === selectedOrder.id ? { ...o, customerConfirmed: true, customerConfirmedAt: Date.now() } : o)
                        setAllOrders(updatedOrders)
                        setLS(LS_ORDERS, updatedOrders)
                        setSelectedOrder(prev => ({ ...prev, customerConfirmed: true, customerConfirmedAt: Date.now() }))
                        upsertOrder({ ...selectedOrder, customerConfirmed: true, customerConfirmedAt: Date.now() })
                        alert('Recebimento confirmado! Obrigado pela preferência.')
                      }
                    }}>
                    <i className="fa-solid fa-check-circle"></i> Confirmar Recebimento
                  </button>
                )}
                {selectedOrder.status === 'entregue' && selectedOrder.customerConfirmed && (
                  <div style={{ padding: '0.5rem 0.75rem', background: '#f0fdf4', borderRadius: '8px', border: '1px solid #bbf7d0', fontSize: '0.82rem', color: '#166534' }}>
                    <i className="fa-solid fa-check-circle"></i> Recebimento confirmado em {selectedOrder.customerConfirmedAt ? new Date(selectedOrder.customerConfirmedAt).toLocaleDateString('pt-BR') : '-'}
                  </div>
                )}
                <button className="admin-btn admin-btn-sec" onClick={() => setSelectedOrder(null)}>Fechar</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'conta' && (
        <div className="admin-section conta-section">
          <div className="admin-header-row">
            <div>
              <h1>Minha Conta</h1>
              <p className="admin-subtitle">Edite suas informações pessoais</p>
            </div>
          </div>
          <div className="conta-card">
            <div className="conta-form" autoComplete="off">
              <div className="form-grid-2">
                <div className="form-group">
                  <label><i className="fa-solid fa-user"></i> Nome completo</label>
                  <div className="input-icon-wrapper">
                    <i className="fa-solid fa-user input-icon"></i>
                    <input type="text" value={editNome} onChange={e => setEditNome(e.target.value)} placeholder={currentUser?.nome || 'Seu nome'} autoComplete="new-name" />
                  </div>
                </div>
                <div className="form-group">
                  <label><i className="fa-solid fa-envelope"></i> Email</label>
                  <div className="input-icon-wrapper">
                    <i className="fa-solid fa-envelope input-icon"></i>
                    <input type="email" value={editEmail} onChange={e => setEditEmail(e.target.value)} placeholder={currentUser?.email || 'seu@email.com'} autoComplete="new-email" />
                  </div>
                </div>
              </div>

              <div className="form-grid-2">
                <div className="form-group">
                  <label><i className="fa-solid fa-phone"></i> Telefone / WhatsApp (Identificador de Login)</label>
                  <div className="input-icon-wrapper">
                    <i className="fa-solid fa-lock input-icon" style={{ color: '#9ca3af' }}></i>
                    <input type="text" value={editTelefone} disabled style={{ backgroundColor: '#e5e7eb', cursor: 'not-allowed', color: '#6b7280' }} placeholder={currentUser?.telefone || '(31) 99999-9999'} />
                  </div>
                </div>
                <div className="form-group">
                  <label><i className="fa-solid fa-id-card"></i> CPF *</label>
                  <div className="input-icon-wrapper">
                    <i className="fa-solid fa-id-card input-icon"></i>
                    <input type="text" value={editCpf} onChange={e => setEditCpf(e.target.value)} placeholder={currentUser?.cpf || currentUser?.endereco?.cpf || '000.000.000-00'} autoComplete="new-cpf" />
                  </div>
                </div>
              </div>

              <div className="form-group">
                <label><i className="fa-solid fa-lock"></i> Nova Senha</label>
                <div className="input-icon-wrapper">
                  <i className="fa-solid fa-lock input-icon"></i>
                  <input type="password" value={editSenha} onChange={e => setEditSenha(e.target.value)} placeholder="••••••" autoComplete="new-password" />
                </div>
              </div>

              <div className="section-divider"></div>

              <h3 className="form-section-title"><i className="fa-solid fa-map-location-dot"></i> Endereço de Entrega</h3>
              <div className="form-group">
                <AddressForm value={editEndereco} onChange={(addr) => setEditEndereco(addr)} />
              </div>

              <div className="form-actions">
                <button className="btn-next conta-save-btn" disabled={savingProfile} onClick={saveProfile}>
                  {savingProfile ? (
                    <span><i className="fa-solid fa-spinner fa-spin"></i> Salvando...</span>
                  ) : (
                    <span><i className="fa-solid fa-check-double"></i> Salvar Alterações</span>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Sticky bottom nav for mobile */}
      <nav className="admin-bottom-nav">
        <button className={`admin-bottom-item ${tab === 'pedidos' ? 'active' : ''}`} onClick={() => setTab('pedidos')} title="Meus Pedidos">
          <i className="fa-solid fa-clipboard-list"></i>
          <span>Pedidos</span>
        </button>
        <button className={`admin-bottom-item ${tab === 'financeiro' ? 'active' : ''}`} onClick={() => setTab('financeiro')} title="Financeiro">
          <i className="fa-solid fa-coins"></i>
          <span>Financeiro</span>
          {pendentes.length > 0 && <span className="admin-bottom-badge">{pendentes.length}</span>}
        </button>
        <button className={`admin-bottom-item ${tab === 'conta' ? 'active' : ''}`} onClick={initConta} title="Minha Conta">
          <i className="fa-solid fa-user-gear"></i>
          <span>Conta</span>
        </button>
        <button className="admin-bottom-item" onClick={onVoltar} title="Voltar ao Catálogo Principal">
          <i className="fa-solid fa-store"></i>
          <span>Catálogo</span>
        </button>
      </nav>

      {/* PRE-PEDIDO EDIT MODAL */}
      {editPreOrder && selectedOrder && (
        <div className="admin-overlay">
          <div className="admin-modal admin-modal-lg" onClick={e => e.stopPropagation()} style={{ maxWidth: '550px' }}>
            <div className="admin-modal-header">
              <h3><i className="fa-solid fa-pen"></i> Editar Comanda — Pedido #{selectedOrder.id.toString().slice(-6)} ({editedPreItems.filter(i => i.qty > 0).reduce((s, i) => s + (Number(i.qty) || 0), 0)} peças totais)</h3>
              <button className="admin-modal-close" onClick={() => { setEditPreOrder(false); setPreAddCart({}); setPreAddCartOrder([]) }}><i className="fa-solid fa-xmark"></i></button>
            </div>
            <div className="admin-modal-body">
              <div style={{ marginBottom: '1rem' }}>
                <h4 style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.5rem' }}>Itens ({editedPreItems.filter(i => i.qty > 0).reduce((s, i) => s + (Number(i.qty) || 0), 0)} peças totais)</h4>
                {editedPreItems.map((i, idx) => (
                  <div key={idx} className="detail-item" style={{ opacity: i.qty <= 0 ? 0.4 : 1 }}>
                    <div style={{ flex: 1 }}>
                      <span className="detail-item-name" style={{ textDecoration: i.qty <= 0 ? 'line-through' : 'none' }}>{i.nome}</span>
                      {i.variantes && Object.keys(i.variantes).length > 0 && (
                        <span className="detail-item-variants" style={{ display: 'block', fontSize: '0.72rem', color: 'var(--admin-text-sec)', marginTop: '2px' }}>
                          {Object.entries(i.variantes).map(([k, v]) => `${k}: ${v}`).join(' | ')}
                        </span>
                      )}
                      <span className="detail-item-qty">{formatPreco(i.preco)}</span>
                      {Number(i.qty) > 1 && (
                        <div style={{ fontSize: '0.74rem', color: 'var(--accent)', fontWeight: 700, marginTop: '0.15rem' }}>
                          <i className="fa-solid fa-calculator"></i> Subtotal: {formatPreco((Number(i.preco) || 0) * (Number(i.qty) || 0))} ({i.qty}x de {formatPreco(i.preco)})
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
                          onChange={e => setEditedPreItems(prev => prev.map((item, idx2) => idx2 === idx ? { ...item, qty: Math.max(0, parseInt(e.target.value, 10) || 0) } : item))}
                          style={{ width: '38px', textAlign: 'center', fontSize: '0.82rem', fontWeight: 700, border: 'none', background: 'transparent', outline: 'none' }}
                        />
                        <button type="button" className="qty-btn-sm" onClick={() => changeQty(idx, 1)}><i className="fa-solid fa-plus"></i></button>
                      </div>
                      <button className="action-btn action-delete" title="Remover" onClick={() => removeEditedItem(idx)}><i className="fa-solid fa-trash"></i></button>
                    </div>
                  </div>
                ))}
                {editedPreItems.length === 0 && <p style={{ fontSize: '0.85rem', color: 'var(--admin-text-sec)' }}>Nenhum item na comanda</p>}
              </div>

              <div style={{ marginBottom: '1rem' }}>
                <h4 style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.5rem' }}><i className="fa-solid fa-plus-circle"></i> Adicionar Produtos</h4>
                <div className="admin-search-prod" style={{ marginBottom: '0.5rem' }}>
                  <i className="fa-solid fa-search"></i>
                  <input type="text" placeholder="Buscar produto..." value={preAddSearch} onChange={e => setPreAddSearch(e.target.value)} style={{ width: '100%' }} />
                </div>
                {filteredPreAddProds.length > 0 && (
                  <div style={{ maxHeight: '180px', overflowY: 'auto', border: '1px solid var(--admin-border)', borderRadius: '8px' }}>
                    {filteredPreAddProds.map(p => {
                      const inCart = preAddCart[p.id]
                      return (
                        <div key={p.id} className="add-prod-row" style={{ padding: '0.4rem 0.6rem' }}>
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
                                onChange={e => setPreAddCartQty(p, e.target.value)}
                                onClick={e => e.stopPropagation()}
                                title="Digite a quantidade"
                                style={{ width: '45px', height: '26px', textAlign: 'center', fontSize: '0.82rem', fontWeight: 700, border: '1px solid var(--admin-border)', borderRadius: '4px', background: 'white', outline: 'none' }}
                              />
                              <button type="button" className="qty-btn-sm" onClick={() => addToPreCart(p)}><i className="fa-solid fa-plus"></i></button>
                            </div>
                          ) : (
                            <button className="add-prod-add" onClick={() => addToPreCart(p)}>
                              <i className="fa-solid fa-plus"></i> Adicionar
                            </button>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
                {(() => {
                  const preAddCartItems = getPreAddCartItemsOrdered()
                  if (preAddCartItems.length === 0) return null
                  return (
                    <div style={{ marginTop: '0.6rem', padding: '0.6rem 0.75rem', background: 'var(--admin-card-bg, #f8fafc)', borderRadius: '8px', border: '1px solid var(--admin-border, #e2e8f0)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.35rem' }}>
                        <span style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--admin-text, #1e293b)' }}>
                          <i className="fa-solid fa-list-ol" style={{ color: '#8b5cf6', marginRight: '4px' }}></i>
                          Itens selecionados (ordem de adição):
                        </span>
                        <button
                          type="button"
                          onClick={() => { setPreAddCart({}); setPreAddCartOrder([]) }}
                          style={{ background: 'transparent', border: 'none', color: '#ef4444', fontSize: '0.72rem', cursor: 'pointer', fontWeight: 600 }}
                        >
                          Limpar
                        </button>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '110px', overflowY: 'auto' }}>
                        {preAddCartItems.map((item, idx) => (
                          <div key={item.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '0.8rem', padding: '2px 0' }}>
                            <span><strong>{idx + 1}.</strong> {item.nome}</span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                              <input
                                type="number"
                                min="1"
                                step="1"
                                value={item.qty}
                                onChange={e => setPreAddCartQty(item.id, e.target.value)}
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
                        className="admin-btn"
                        style={{ marginTop: '0.5rem', width: '100%', fontSize: '0.82rem', background: '#8b5cf6', color: 'white', borderColor: '#8b5cf6', justifyContent: 'center' }}
                        onClick={confirmPreAdd}
                      >
                        <i className="fa-solid fa-check"></i> Adicionar {preAddCartItems.reduce((s, i) => s + (Number(i.qty) || 0), 0)} item(ns)
                      </button>
                    </div>
                  )
                })()}
                {!preAddSearch && <p style={{ fontSize: '0.75rem', color: 'var(--admin-text-sec)' }}>Digite o nome do produto para buscá-lo no catálogo</p>}
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
                <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>Total: <strong style={{ color: 'var(--accent)', fontSize: '1.1rem' }}>{formatPreco(editedPreItems.filter(i => i.qty > 0).reduce((s, i) => s + i.preco * i.qty, 0))}</strong></span>
                <span style={{ fontSize: '0.78rem', color: 'var(--admin-text-sec)' }}>{editedPreItems.filter(i => i.qty > 0).reduce((s, i) => s + (Number(i.qty) || 0), 0)} peças totais ({editedPreItems.filter(i => i.qty > 0).length} produtos)</span>
              </div>

              <div className="modal-actions">
                <button className="admin-btn admin-btn-sec" onClick={() => { setEditPreOrder(false); setPreAddCart({}); setPreAddCartOrder([]) }}>Cancelar</button>
                <button className="admin-btn" style={{ background: 'var(--success)', color: 'white', borderColor: 'var(--success)' }} disabled={editedPreItems.filter(i => i.qty > 0).length === 0} onClick={() => savePrePedidoEdits(editedPreItems.filter(i => i.qty > 0))}>
                  <i className="fa-solid fa-check"></i> Salvar Alterações
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* USER DELIVERY MODAL (EM ROTA) */}
      {showUserDelivery && (
        <div className="admin-overlay">
          <div className="admin-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '520px' }}>
            <div className="admin-modal-header">
              <h3><i className="fa-solid fa-rotate-left"></i> Registrar Pagamento / Devolução</h3>
              <button className="admin-modal-close" onClick={() => setShowUserDelivery(null)}><i className="fa-solid fa-xmark"></i></button>
            </div>
            <div className="admin-modal-body">
              <p style={{ fontSize: '0.85rem', color: 'var(--admin-text-sec)', marginBottom: '0.75rem' }}>
                Informe o que deseja <strong>pagar</strong> e o que vai <strong>devolver</strong>.
              </p>

              {/* Items */}
              <div style={{ marginBottom: '1rem' }}>
                {showUserDelivery.items.map((i, idx) => {
                  const returnQty = userReturnQtys[i.id] || 0
                  const payQty = userPayQtys[i.id] || 0
                  const maxReturn = i.qty
                  const remaining = i.qty - returnQty
                  return (
                    <div key={idx} style={{ padding: '0.6rem 0', borderBottom: '1px solid var(--admin-border)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.35rem' }}>
                        <span style={{ fontSize: '0.85rem', fontWeight: 500 }}>{i.nome} ({i.qty}x)</span>
                        <span style={{ fontSize: '0.82rem', fontWeight: 600 }}>{formatPreco(i.preco * i.qty)}</span>
                      </div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--admin-text-sec)', marginBottom: '0.35rem' }}>
                        {i.preco.toFixed(2).replace('.', ',')} /un — {i.tipo === 'avista' ? 'À Vista' : 'A Prazo'}
                      </div>
                      <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.82rem' }}>
                          <span style={{ color: 'var(--success)', fontWeight: 600 }}>Pagar:</span>
                          <input type="number" min="0" max={maxReturn} step="1" value={payQty || ''}
                            placeholder="0"
                            onChange={e => {
                              const val = e.target.value === '' ? '' : Math.min(Number(e.target.value), maxReturn)
                              setUserPayQtys(prev => ({ ...prev, [i.id]: val }))
                            }}
                            style={{ width: '50px', padding: '0.25rem 0.35rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.82rem', textAlign: 'center' }}
                          />
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.82rem' }}>
                          <span style={{ color: 'var(--danger)', fontWeight: 600 }}>Devolver:</span>
                          <input type="number" min="0" max={maxReturn} step="1" value={returnQty || ''}
                            placeholder="0"
                            onChange={e => {
                              const val = e.target.value === '' ? '' : Math.min(Number(e.target.value), maxReturn)
                              setUserReturnQtys(prev => ({ ...prev, [i.id]: val }))
                            }}
                            style={{ width: '50px', padding: '0.25rem 0.35rem', borderRadius: '6px', border: '1px solid var(--admin-border)', fontSize: '0.82rem', textAlign: 'center' }}
                          />
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>

              {/* Auto-calc summary */}
              {(() => {
                const totalOriginal = showUserDelivery.items.reduce((s, i) => s + i.preco * i.qty, 0)
                const totalPago = showUserDelivery.items.reduce((s, i) => s + i.preco * (userPayQtys[i.id] || 0), 0)
                const totalDevolvido = showUserDelivery.items.reduce((s, i) => s + i.preco * (userReturnQtys[i.id] || 0), 0)
                const totalCobrar = totalOriginal - totalDevolvido
                return (
                  <div style={{ background: '#f9fafb', borderRadius: '10px', padding: '0.75rem 1rem', marginBottom: '1rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', marginBottom: '0.25rem' }}>
                      <span>Total original</span>
                      <span>{formatPreco(totalOriginal)}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', marginBottom: '0.25rem', color: 'var(--success)' }}>
                      <span><i className="fa-solid fa-check-circle"></i> Total a pagar</span>
                      <span style={{ fontWeight: 700 }}>{formatPreco(totalPago)}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', marginBottom: '0.25rem', color: 'var(--danger)' }}>
                      <span><i className="fa-solid fa-rotate-left"></i> Total devolvido</span>
                      <span style={{ fontWeight: 700 }}>{formatPreco(totalDevolvido)}</span>
                    </div>
                    <div style={{ borderTop: '1px solid var(--admin-border)', marginTop: '0.35rem', paddingTop: '0.35rem', display: 'flex', justifyContent: 'space-between', fontSize: '0.9rem' }}>
                      <span style={{ fontWeight: 700 }}>Total a cobrar</span>
                      <span style={{ fontWeight: 800, color: totalCobrar > 0 ? 'var(--accent)' : 'var(--success)' }}>{formatPreco(totalCobrar)}</span>
                    </div>
                  </div>
                )
              })()}

              {/* Document upload (optional) */}
              <div style={{ marginBottom: '1rem' }}>
                <p style={{ fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.5rem' }}>
                  <i className="fa-solid fa-file"></i> Documentos <span style={{ fontWeight: 400, fontSize: '0.75rem', color: 'var(--admin-text-sec)' }}>(opcional — apenas para primeiro cadastro)</span>
                </p>
                <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                  <div style={{ flex: 1, minWidth: '140px' }}>
                    <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 500, marginBottom: '0.25rem', color: 'var(--admin-text-sec)' }}>Foto de Identidade</label>
                    <input type="file" accept="image/*" onChange={e => handleFile(e, 'identity')} style={{ fontSize: '0.75rem', width: '100%' }} />
                    {identityPreview && <img src={identityPreview} alt="Preview" style={{ maxWidth: '100%', maxHeight: '60px', marginTop: '0.25rem', borderRadius: '4px' }} />}
                  </div>
                  <div style={{ flex: 1, minWidth: '140px' }}>
                    <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 500, marginBottom: '0.25rem', color: 'var(--admin-text-sec)' }}>Comprovante de Endereço</label>
                    <input type="file" accept="image/*" onChange={e => handleFile(e, 'address')} style={{ fontSize: '0.75rem', width: '100%' }} />
                    {addressPreview && <img src={addressPreview} alt="Preview" style={{ maxWidth: '100%', maxHeight: '60px', marginTop: '0.25rem', borderRadius: '4px' }} />}
                  </div>
                </div>
              </div>

              <div className="modal-actions">
                <button className="admin-btn admin-btn-sec" onClick={() => setShowUserDelivery(null)}>Cancelar</button>
                <button className="admin-btn" style={{ background: 'var(--success)', color: 'white', borderColor: 'var(--success)' }}
                  disabled={finalizing || Object.values(userReturnQtys).every(v => !v || v <= 0)}
                  onClick={finalizarUserEntrega}>
                  {finalizing ? (
                    <><i className="fa-solid fa-spinner fa-spin"></i> Finalizando...</>
                  ) : (
                    <><i className="fa-solid fa-check"></i> Finalizar Pedido</>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* COMANDA MODAL */}
      {showComanda && (
        <div className="admin-overlay">
          <div className="admin-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '500px' }}>
            <div className="admin-modal-header" style={{ background: 'var(--accent)', color: 'white' }}>
              <h3 style={{ color: 'white' }}><i className="fa-solid fa-receipt"></i> Comanda #{showComanda.id.toString().slice(-6)}</h3>
              <button className="admin-modal-close" onClick={() => setShowComanda(null)} style={{ color: 'white' }}><i className="fa-solid fa-xmark"></i></button>
            </div>
            <div className="admin-modal-body" style={{ maxHeight: '75vh', overflowY: 'auto' }}>
              <div style={{ padding: '0.5rem 0', borderBottom: '2px dashed var(--admin-border)', marginBottom: '1rem', textAlign: 'center' }}>
                <strong style={{ fontSize: '0.9rem' }}>{showComanda.customer?.nome || 'Cliente'}</strong>
                <p style={{ fontSize: '0.78rem', color: 'var(--admin-text-sec)' }}>
                  {formatDate(showComanda.date)} &middot; {(() => {
                    const stInfo = getUserOrderStatusInfo(showComanda.status)
                    return <span className={`status-tag ${stInfo.className}`} style={{ fontSize: '0.7rem' }}>{stInfo.label}</span>
                  })()}
                </p>
              </div>

              <div style={{ marginBottom: '1rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', fontWeight: 600, color: 'var(--admin-text-sec)', padding: '0.35rem 0', borderBottom: '1px solid var(--admin-border)' }}>
                  <span>Item</span>
                  <span style={{ textAlign: 'center', width: '50px' }}>Qtd</span>
                  <span style={{ textAlign: 'right', width: '80px' }}>Valor</span>
                </div>
                {showComanda.items.map((i, idx) => (
                  <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.4rem 0', borderBottom: '1px solid #f0f0f0', fontSize: '0.82rem' }}>
                    <span style={{ flex: 1 }}>{i.nome}</span>
                    <span style={{ textAlign: 'center', width: '50px', fontWeight: 600 }}>{i.qty}x</span>
                    <span style={{ textAlign: 'right', width: '80px', fontWeight: 600 }}>{formatPreco(i.preco * i.qty)}</span>
                  </div>
                ))}
              </div>

              <div style={{ borderTop: '2px solid var(--admin-border)', paddingTop: '0.75rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.25rem', fontSize: '0.82rem' }}>
                  <span>Total à vista</span>
                  <span style={{ fontWeight: 600 }}>{formatPreco(showComanda.totalAvista || 0)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.25rem', fontSize: '0.82rem' }}>
                  <span>Total a prazo</span>
                  <span style={{ fontWeight: 600, color: 'var(--warning)' }}>{formatPreco(showComanda.totalAprazo || 0)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '1rem', borderTop: '1px solid var(--admin-border)', paddingTop: '0.5rem', marginTop: '0.25rem' }}>
                  <span style={{ fontWeight: 700 }}>Total Geral</span>
                  <span style={{ fontWeight: 800, color: 'var(--accent)' }}>{formatPreco(showComanda.total)}</span>
                </div>
              </div>

              <div style={{ marginTop: '0.75rem', padding: '0.5rem', background: '#f9fafb', borderRadius: '8px', fontSize: '0.78rem', color: 'var(--admin-text-sec)', textAlign: 'center' }}>
                {showComanda.pagamento === 'aprazo' ? 'Pagamento: A Prazo' : showComanda.pagamento === 'avista' ? 'Pagamento: À Vista' : 'Pagamento: Misto'}
              </div>
            </div>

            <div className="admin-modal-footer" style={{ padding: '0.75rem 1.25rem', borderTop: '1px solid var(--admin-border)', display: 'flex', justifyContent: 'flex-end' }}>
              <button className="admin-btn admin-btn-sec" onClick={() => setShowComanda(null)}>Fechar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
