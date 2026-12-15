import { useState, useMemo, useEffect, useCallback, useRef, Suspense } from 'react'
import AddressForm from './components/AddressForm'
import { lazyRetry } from './lib/lazyRetry'

const Admin = lazyRetry(() => import('./pages/Admin'))
const UserDashboard = lazyRetry(() => import('./pages/UserDashboard'))
const KitPage = lazyRetry(() => import('./pages/KitPage'))
const LandingPage = lazyRetry(() => import('./pages/LandingPage'))
const NeutralCatalog = lazyRetry(() => import('./pages/NeutralCatalog'))
const InstallApp = lazyRetry(() => import('./pages/InstallApp'))
import { supabase, upsertOrder, upsertUser, saveUserViaWebhook, generateLoginToken, consumeLoginToken, flushPendingOrders, normTel, samePhone, formatImageUrl, checkPhoneExists, getSyncStatus } from './lib/supabase'
import { idbGet, idbSet } from './lib/idb'
import { searchMatches } from './lib/search'
import './App.css'

const LS_SESSAO = 'thsm_sessao'
const LS_ORDERS = 'thsm_admin_orders'
const LS_ADMIN = 'thsm_admin_auth'
const LS_CART = 'thsm_user_cart'
const WEBHOOK_URL = 'https://plug-sales-dispatch-app-n8n-2.hx8235.easypanel.host/webhook/novo-pedido'
const WEBHOOK_RECOVER_URL = 'https://plug-sales-dispatch-app-n8n-2.hx8235.easypanel.host/webhook/recuperar-senha'
const WHATSAPP_FORCE_URL = 'https://plug-sales-dispatch-app-n8n-2.hx8235.easypanel.host/webhook/whatsapp-force'
const ADMIN_NOTIFY_PHONES = ['5531988868362', '5532988157834']
const ADMIN_USER = 'thsmadmin'
const ADMIN_PASS = 'th2026smdistribuidora!'

function safeSetItem(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)) } catch (e) { console.warn('safeSetItem falha:', key, e) }
}

function App() {
  const [search, setSearch] = useState('')
  const [categoria, setCategoria] = useState('TODOS')
  const [selected, setSelected] = useState(null)
  const [modalQty, setModalQty] = useState(1)
  const [currentPage, setCurrentPage] = useState(1)
  const [imageErrors, setImageErrors] = useState({})
  const [sortBy, setSortBy] = useState('nome-asc')
  const [priceRange, setPriceRange] = useState([0, 5000])
  const [onlyInStock, setOnlyInStock] = useState(false)
  const [tipoDevolucao, setTipoDevolucao] = useState('todos')
  const [cart, setCart] = useState(() => {
    try {
      const saved = localStorage.getItem(LS_CART)
      return saved ? JSON.parse(saved) : {}
    } catch {
      return {}
    }
  })

  useEffect(() => {
    try {
      if (cart && typeof cart === 'object' && Object.keys(cart).length > 0) {
        localStorage.setItem(LS_CART, JSON.stringify(cart))
      } else {
        localStorage.removeItem(LS_CART)
      }
    } catch (e) {
      console.warn('Erro ao salvar cart no localStorage:', e)
    }
  }, [cart])
  const [cartOpen, setCartOpen] = useState(false)
  const [toast, setToast] = useState(null)
  const [showFilters, setShowFilters] = useState(false)
  const [checkout, setCheckout] = useState(null)
  const [customer, setCustomer] = useState({ nome: '', email: '', telefone: '', senha: '', cpf: '', endereco: { cep: '', estado: '', cidade: '', bairro: '', rua: '', numero: '', complemento: '' } })
  const [phoneCheckLoading, setPhoneCheckLoading] = useState(false)
  const [phoneRegistered, setPhoneRegistered] = useState(false)
  const [registeredUserName, setRegisteredUserName] = useState('')
  const [registeredUserHasSenha, setRegisteredUserHasSenha] = useState(false)
  const [phoneChecked, setPhoneChecked] = useState(false)
  const phoneCheckTimeoutRef = useRef(null)
  const [pagamento, setPagamento] = useState('aprazo')
  const [confirmaSemDevolucao, setConfirmaSemDevolucao] = useState(false)
  const [checkoutSubmitting, setCheckoutSubmitting] = useState(false)
  const [showLogin, setShowLogin] = useState(false)
  const [loginEmail, setLoginEmail] = useState('')
  const [loginSenha, setLoginSenha] = useState('')
  const [loginNome, setLoginNome] = useState('')
  const [isRegistering, setIsRegistering] = useState(false)
  const [showAdminLogin, setShowAdminLogin] = useState(false)
  const [adminUser, setAdminUser] = useState('')
  const [adminPass, setAdminPass] = useState('')
  const [initialOrderId, setInitialOrderId] = useState(null)
  const [showAddressRequired, setShowAddressRequired] = useState(false)
  const [addressRequiredEndereco, setAddressRequiredEndereco] = useState({ cep: '', estado: '', cidade: '', bairro: '', rua: '', numero: '', complemento: '' })
  const [triedSaveRequired, setTriedSaveRequired] = useState(false)
  const [showAddressEdit, setShowAddressEdit] = useState(false)
  const [triedSaveEdit, setTriedSaveEdit] = useState(false)
  const [addressEditEndereco, setAddressEditEndereco] = useState({ cep: '', estado: '', cidade: '', bairro: '', rua: '', numero: '', complemento: '' })
  const [savingAddress, setSavingAddress] = useState(false)
  const [showForgotPassword, setShowForgotPassword] = useState(false)
  const [forgotPhone, setForgotPhone] = useState('')
  const [showRecoverPassword, setShowRecoverPassword] = useState(false)
  const [recoverTelefone, setRecoverTelefone] = useState('')
  const [recoverNewPassword, setRecoverNewPassword] = useState('')
  const [adminAuth, setAdminAuth] = useState(() => {
    try { const d = localStorage.getItem(LS_ADMIN); return d ? JSON.parse(d) : null } catch { return null }
  })
  const [forceOrderLogin, setForceOrderLogin] = useState(false)
  const [showNomeObrigatorio, setShowNomeObrigatorio] = useState(false)
  const [nomeObrigatorioValue, setNomeObrigatorioValue] = useState('')
  const [currentUser, setCurrentUser] = useState(() => {
    try { const d = localStorage.getItem(LS_SESSAO); return d ? JSON.parse(d) : null } catch { return null }
  })
  const [produtosMerged, setProdutosMerged] = useState(() => {
    try {
      const cached = localStorage.getItem('thsm_cached_produtos')
      return cached ? JSON.parse(cached) : []
    } catch {
      return []
    }
  })
  const [prodVariants, setProdVariants] = useState(() => {
    try { return JSON.parse(localStorage.getItem('thsm_prod_variants')) || {} } catch { return {} }
  })
  const [selectedVariants, setSelectedVariants] = useState({})
  const ITEMS_PER_PAGE = 12

  const getRouteFromHash = useCallback(() => {
    const pathname = (window.location.pathname || '/').replace(/\/+$/, '').toLowerCase()
    if (pathname === '/installapp') return 'installapp'
    if (new URLSearchParams(window.location.search).has('pedido')) return 'userdash'
    if (new URLSearchParams(window.location.search).has('login')) return 'userdash'
    if (new URLSearchParams(window.location.search).has('recover')) return 'catalog'
    const hash = window.location.hash.replace(/^#/, '') || '/'
    const path = hash.replace(/\/+$/, '') || '/'
    if (path.toLowerCase() === '/installapp') return 'installapp'
    if (path.startsWith('/admin')) return 'admin'
    if (path.startsWith('/minha-conta')) return 'userdash'
    if (path.startsWith('/kit')) return 'kit'
    if (path.startsWith('/revender')) return 'landing'
    if (path.startsWith('/catalogo-neutro') || path.startsWith('/vitrine') || path.startsWith('/catalogo-cliente') || path.startsWith('/catalogo-sem-marca') || path === '/catalogo') return 'neutral-catalog'
    return 'catalog'
  }, [])

  const [route, setRoute] = useState(getRouteFromHash)

  const navigate = useCallback((path) => {
    window.location.hash = path
    setRoute(getRouteFromHash())
  }, [getRouteFromHash])

  useEffect(() => {
    const onHashChange = () => setRoute(getRouteFromHash())
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [getRouteFromHash])

  useEffect(() => {
    if (produtosMerged.length === 0) {
      idbGet('thsm_cached_produtos').then(cached => {
        if (Array.isArray(cached) && cached.length > 0) {
          setProdutosMerged(prev => (prev.length > 0 ? prev : cached))
        }
      }).catch(() => {})
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const lastProductsFetchRef = useRef(0)
  const fetchProductsDB = useCallback(async (preloadedData = null, force = false) => {
    const applyProducts = (list) => {
      const valid = (list || []).filter(p => {
        if (p.deleted) return false
        if (!p.id || String(p.id).trim() === '') return false
        if (!p.nome || String(p.nome).trim() === '') return false
        return true
      })
      if (valid.length > 0) {
        setProdutosMerged(valid)
        idbSet('thsm_cached_produtos', valid).catch(() => {})
        try {
          localStorage.setItem('thsm_cached_produtos', JSON.stringify(valid))
          localStorage.setItem('thsm_cached_produtos_ts', String(Date.now()))
        } catch {}
      }
      return valid
    }

    if (Array.isArray(preloadedData)) {
      applyProducts(preloadedData)
      lastProductsFetchRef.current = Date.now()
      return
    }

    const now = Date.now()
    if (!force && now - lastProductsFetchRef.current < 60000 && produtosMerged.length > 5) return
    lastProductsFetchRef.current = now

    try {
      const cachedVer = localStorage.getItem('thsm_cached_produtos_ver')
      if (!force && cachedVer && produtosMerged.length > 5) {
        const status = await getSyncStatus()
        const serverVer = status?.tables?.produtos
        const serverCount = serverVer ? parseInt(String(serverVer).split(':')[0], 10) : 0
        if (serverVer && serverVer === cachedVer && (!serverCount || produtosMerged.length >= serverCount)) {
          return
        }
        const { data } = await supabase.from('produtos').select('*')
        if (data?.length) {
          applyProducts(data)
          if (serverVer) try { localStorage.setItem('thsm_cached_produtos_ver', serverVer) } catch {}
        }
        return
      }
    } catch {}

    supabase.from('produtos').select('*').then(({ data }) => {
      if (data?.length) {
        applyProducts(data)
        getSyncStatus().then(st => {
          if (st?.tables?.produtos) try { localStorage.setItem('thsm_cached_produtos_ver', st.tables.produtos) } catch {}
        }).catch(() => {})
      }
    }).catch(() => {})
  }, [produtosMerged.length])

  const getProdVariants = useCallback((p) => {
    if (!p) return {}
    if (p.variantes && typeof p.variantes === 'object' && Object.keys(p.variantes).length > 0) {
      return p.variantes
    }
    return prodVariants[p.id] || {}
  }, [prodVariants])

  useEffect(() => {
    let lastCheck = Date.now()
    const onVisChange = () => {
      if (document.visibilityState !== 'visible') return
      if (Date.now() - lastCheck < 300000) return // 5 min cooldown on mobile tab switch
      lastCheck = Date.now()
      fetchProductsDB()
      flushPendingOrders()
    }
    document.addEventListener('visibilitychange', onVisChange)
    return () => document.removeEventListener('visibilitychange', onVisChange)
  }, [fetchProductsDB])

  // Remover lógicas antigas de limpeza do localStorage de produtos

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const pid = params.get('pedido')
    const loginToken = params.get('login')
    const recoverToken = params.get('recover')

    if (recoverToken) {
      consumeLoginToken(recoverToken).then(telefone => {
        if (telefone) {
          setRecoverTelefone(telefone)
          setShowRecoverPassword(true)
        } else {
          showToast('Link de recuperação inválido ou expirado', 'error')
        }
      })
      const url = new URL(window.location)
      url.searchParams.delete('recover')
      window.history.replaceState({}, '', url)
      return
    }

    if (loginToken) {
      const doLogin = async (telefone) => {
        sessionStorage.setItem('thsm_user_tab', 'pedidos')
        const norm = normTel(telefone)
        const rawOnly = norm.replace(/^55/, '')
        const { data: user } = await supabase.from('usuarios').select('*').or(`telefone.eq.${norm},telefone.eq.${rawOnly}`).maybeSingle()
        if (user) {
          setCurrentUser(user)
          safeSetItem(LS_SESSAO, user)
          showToast(`Bem-vindo, ${user.nome}!`)
          const addr = user.endereco || {}
          if (!addr.cep || !addr.cidade || !addr.rua || !addr.numero) {
            setAddressRequiredEndereco({ cep: addr.cep || '', estado: addr.estado || '', cidade: addr.cidade || '', bairro: addr.bairro || '', rua: addr.rua || '', numero: addr.numero || '', complemento: addr.complemento || '' })
            setShowAddressRequired(true)
          } else {
            navigate('/minha-conta')
          }
        } else {
          showToast('Usuário não encontrado', 'error')
        }
      }
      try {
        const telefone = atob(loginToken)
        doLogin(telefone)
      } catch { /* ignore invalid base64 */ }
      const url = new URL(window.location)
      url.searchParams.delete('login')
      window.history.replaceState({}, '', url)
      return
    }

    if (pid) {
      setInitialOrderId(Number(pid))
      try { localStorage.removeItem(LS_SESSAO) } catch {}
      setCurrentUser(null)
      setForceOrderLogin(true)
      const url = new URL(window.location)
      url.searchParams.delete('pedido')
      window.history.replaceState({}, '', url)
      navigate('/')
      showToast('Faça login para ver seu pedido')
      setTimeout(() => setShowLogin(true), 150)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const loginAdmin = () => {
    if (adminUser === ADMIN_USER && adminPass === ADMIN_PASS) {
      const auth = { loggedIn: true, timestamp: Date.now() }
      safeSetItem(LS_ADMIN, auth)
      setAdminAuth(auth)
      setShowAdminLogin(false)
      setAdminUser('')
      setAdminPass('')
      navigate('/admin')
    } else {
      alert('Usuário ou senha incorretos')
    }
  }

  useEffect(() => {
    localStorage.removeItem('thsm_usuarios')
    if (currentUser) safeSetItem(LS_SESSAO, currentUser); else localStorage.removeItem(LS_SESSAO)
  }, [currentUser])

  useEffect(() => {
    if (!currentUser) return
    const nome = (currentUser.nome || '').trim()
    if (!nome || /^usu?[áa]rios?$/i.test(nome)) {
      setNomeObrigatorioValue(currentUser.nome || '')
      setShowNomeObrigatorio(true)
    }
  }, [currentUser])

  const salvarNomeObrigatorio = async () => {
    const nomeTxt = nomeObrigatorioValue.trim()
    if (nomeTxt.length < 2 || /^usu?[áa]rios?$/i.test(nomeTxt)) { showToast('Informe seu nome completo', 'error'); return }
    if (!currentUser) return
    setSavingNome(true)
    try {
      const payload = {
        ...currentUser,
        id: currentUser.id,
        telefone: currentUser.telefone,
        nome: nomeTxt,
        email: currentUser.email || '',
        endereco: { ...(currentUser.endereco || {}), senha: currentUser.endereco?.senha || '', cpf: currentUser.cpf || currentUser.endereco?.cpf || '' }
      }
      const saved = await saveUserViaWebhook(payload)
      if (!saved) throw new Error('Erro ao salvar nome no servidor')
      setCurrentUser(saved)
      setShowNomeObrigatorio(false)
      showToast('Nome atualizado com sucesso!')
    } catch (e) {
      console.error('Erro ao salvar nome:', e)
      showToast('Erro ao salvar nome', 'error')
    } finally {
      setSavingNome(false)
    }
  }
  useEffect(() => {
    const session = localStorage.getItem(LS_SESSAO)
    if (session) {
      try {
        const cur = JSON.parse(session)
        if (cur && (cur.id || cur.telefone)) {
          let q = supabase.from('usuarios').select('*')
          if (cur.id) q = q.eq('id', cur.id)
          else q = q.eq('telefone', normTel(cur.telefone))
          q.maybeSingle().then(({ data }) => {
            if (data && data.id) {
              if (cur.id && data.id !== cur.id) return
              if (cur.telefone && !samePhone(data.telefone, cur.telefone)) return
              setCurrentUser(data)
            }
          }).catch(() => {})
        }
      } catch {}
    }
    fetchProductsDB()
    // Reenvia cadastros que falharam por falta de conexão
    ;(async () => {
      try {
        const pendentes = JSON.parse(localStorage.getItem('thsm_pending_users') || '[]')
        if (!pendentes.length) return
        const enviados = []
        for (const u of pendentes) {
          const { telefone } = u
          const dbUser = {
            telefone,
            nome: u.nome,
            email: u.email || '',
            endereco: u.endereco || {}
          }
          if (u.cpf && !dbUser.endereco.cpf) {
            dbUser.endereco.cpf = u.cpf
          }
          const { data, error } = await supabase.from('usuarios').upsert(dbUser, { onConflict: 'telefone' }).select().single()
          if (!error || error.code === '23505') {
            enviados.push(telefone)
          }
        }
        if (enviados.length) localStorage.setItem('thsm_pending_users', JSON.stringify(pendentes.filter(u => !enviados.includes(u.telefone))))
      } catch {}
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (route === 'admin' && !adminAuth?.loggedIn) {
      setShowAdminLogin(true)
    }
  }, [route, adminAuth])

  useEffect(() => {
    fetchProductsDB()
  }, [route, fetchProductsDB])

  const showToast = useCallback((msg, type = 'success') => {
    setToast({ msg, type })
    setTimeout(() => setToast(null), 2500)
  }, [])

  const categorias = useMemo(() => [
    'TODOS',
    'Encomendas da Empresa',
    ...[...new Set((produtosMerged || []).map(p => p?.categoria).filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b), 'pt-BR'))
  ], [produtosMerged])

  const [priceMin, priceMax] = useMemo(() => {
    const prices = (produtosMerged || []).map(p => Number(p.preco) || 0)
    if (prices.length === 0) return [0, 5000]
    return [Math.floor(Math.min(...prices)), Math.ceil(Math.max(...prices)) || 5000]
  }, [produtosMerged])

  const filtered = useMemo(() => {
    const term = (search || '').toLowerCase().trim()
    return (produtosMerged || []).filter(p => {
      if (!p) return false
      const nome = String(p.nome || '')
      const cat = String(p.categoria || '')
      if (term && !searchMatches(nome, term) && !searchMatches(cat, term) && !searchMatches(p.descricao, term)) return false
      if (categoria === 'Encomendas da Empresa') {
        if (!p.semDevolucao) return false
      } else if (categoria !== 'TODOS' && cat !== categoria) return false
      const preco = Number(p.preco) || 0
      if (preco < priceRange[0] || preco > priceRange[1]) return false
      if (onlyInStock && (Number(p.estoque) || 0) <= 0) return false
      if (tipoDevolucao === 'com' && p.semDevolucao) return false
      if (tipoDevolucao === 'sem' && !p.semDevolucao) return false
      return true
    }).sort((a, b) => {
      const nameA = String(a?.nome || '')
      const nameB = String(b?.nome || '')
      const precoA = Number(a?.preco) || 0
      const precoB = Number(b?.preco) || 0
      switch (sortBy) {
        case 'preco-asc': return precoA - precoB
        case 'preco-desc': return precoB - precoA
        case 'nome-desc': return nameB.localeCompare(nameA, 'pt-BR')
        default: return nameA.localeCompare(nameB, 'pt-BR')
      }
    })
  }, [search, categoria, priceRange, onlyInStock, sortBy, tipoDevolucao, produtosMerged])

  const totalPages = Math.ceil(filtered.length / ITEMS_PER_PAGE)
  const paginated = filtered.slice((currentPage - 1) * ITEMS_PER_PAGE, currentPage * ITEMS_PER_PAGE)

  useEffect(() => { setCurrentPage(1) }, [search, categoria, priceRange, onlyInStock, sortBy, tipoDevolucao])

  const clearAllFilters = () => {
    setSearch('')
    setCategoria('TODOS')
    setPriceRange([priceMin, priceMax])
    setOnlyInStock(false)
    setTipoDevolucao('todos')
    setSortBy('nome-asc')
  }

  const activeFiltersCount = useMemo(() => {
    let count = 0
    if (categoria !== 'TODOS') count++
    if (onlyInStock) count++
    if (tipoDevolucao !== 'todos') count++
    if (priceRange[0] > priceMin || priceRange[1] < priceMax) count++
    if (search && search.trim()) count++
    return count
  }, [categoria, onlyInStock, tipoDevolucao, priceRange, search, priceMin, priceMax])

  const formatPreco = (v) => `R$ ${Number(v).toFixed(2).replace('.', ',')}`

  const handleImageError = (id) => setImageErrors(prev => ({ ...prev, [id]: true }))

  const cartItems = useMemo(() => Object.values(cart).filter(i => i.qty > 0), [cart])
  const cartTotal = useMemo(() => cartItems.reduce((s, i) => s + i.preco * i.qty, 0), [cartItems])
  const cartCount = useMemo(() => cartItems.reduce((s, i) => s + i.qty, 0), [cartItems])
  const hasSemDevolucao = useMemo(() => cartItems.some(i => i.semDevolucao), [cartItems])



  // --- Auth ---
  const fazerLogin = async () => {
    const isEmailInput = loginEmail.includes('@')
    let user = null

    if (isEmailInput) {
      const emailClean = loginEmail.trim().toLowerCase()
      const { data, error } = await supabase.from('usuarios').select('*').ilike('email', emailClean).maybeSingle()
      if (!error && data) user = data
    } else {
      const norm = normTel(loginEmail)
      const rawOnly = norm.replace(/^55/, '')
      if (norm) {
        const { data, error } = await supabase.from('usuarios').select('*').or(`telefone.eq.${norm},telefone.eq.${rawOnly}`).maybeSingle()
        if (!error && data) user = data
      }
    }

    if (!user) { showToast('Login não existe ou incorreto', 'error'); return }
    const senha = user.endereco?.senha
    if (senha && loginSenha !== senha) { showToast('Senha incorreta', 'error'); return }

    setCurrentUser(user)
    safeSetItem(LS_SESSAO, user)
    setShowLogin(false)
    setLoginEmail('')
    setLoginSenha('')
    showToast(`Bem-vindo, ${user.nome}!`)
    if (forceOrderLogin) {
      setForceOrderLogin(false)
      navigate('/minha-conta')
    }
    const addr = user.endereco || {}
    if (!addr.cep || !addr.cidade || !addr.rua || !addr.numero) {
      setAddressRequiredEndereco({ cep: addr.cep || '', estado: addr.estado || '', cidade: addr.cidade || '', bairro: addr.bairro || '', rua: addr.rua || '', numero: addr.numero || '', complemento: addr.complemento || '' })
      setShowAddressRequired(true)
    }
  }

  const fazerRegistro = async () => {
    const isEmailInput = loginEmail.includes('@')
    const telefone = isEmailInput ? '' : normTel(loginEmail)

    if (!telefone && !isEmailInput) { showToast('Telefone inválido', 'error'); return }
    if (telefone && telefone.replace(/\D/g, '').length < 11) { showToast('Telefone inválido (informe DDD + número)', 'error'); return }
    if (!loginNome.trim()) { showToast('Informe seu nome completo', 'error'); return }
    if (!loginSenha) { showToast('Informe uma senha para sua conta', 'error'); return }

    if (telefone) {
      const check = await checkPhoneExists(telefone)
      if (check.exists) {
        showToast('Este telefone já possui cadastro. Por favor, faça login com sua senha.', 'error')
        setIsRegistering(false)
        return
      }
    } else if (isEmailInput) {
      const { data: existing } = await supabase.from('usuarios').select('*').ilike('email', loginEmail.trim()).maybeSingle()
      if (existing) {
        showToast('E-mail já cadastrado. Faça login.', 'error')
        setIsRegistering(false)
        return
      }
    }

    const nome = loginNome.trim()
    const payload = {
      telefone,
      nome,
      email: isEmailInput ? loginEmail.trim() : '',
      endereco: { senha: loginSenha || '', origem: 'Registro do Site' }
    }

    const saved = await saveUserViaWebhook(payload)
    if (!saved || (!saved.id && !saved.telefone)) {
      showToast('Erro ao criar cadastro no banco de dados. Tente novamente.', 'error')
      return
    }

    setCurrentUser(saved)
    safeSetItem(LS_SESSAO, saved)
    setShowLogin(false)
    setLoginEmail('')
    setLoginSenha('')
    setLoginNome('')
    showToast('Conta criada com sucesso!')
    if (forceOrderLogin) {
      setForceOrderLogin(false)
      navigate('/minha-conta')
    }
    const addr = saved.endereco || {}
    if (!addr.cep || !addr.cidade || !addr.rua || !addr.numero) {
      setAddressRequiredEndereco({ cep: addr.cep || '', estado: addr.estado || '', cidade: addr.cidade || '', bairro: addr.bairro || '', rua: addr.rua || '', numero: addr.numero || '', complemento: addr.complemento || '' })
      setShowAddressRequired(true)
    }
  }

  const logout = () => {
    if (!window.confirm('Tem certeza que deseja sair?')) return
    setCurrentUser(null)
    localStorage.removeItem(LS_SESSAO)
    showToast('Você saiu da sua conta')
  }

  const requestPasswordRecover = async () => {
    const raw = forgotPhone.replace(/\D/g, '')
    const telefone = normTel(raw)
    const rawOnly = telefone.replace(/^55/, '')
    if (!telefone || raw.length < 10) { showToast('Informe um telefone válido', 'error'); return }

    const { data: user } = await supabase.from('usuarios').select('*').or(`telefone.eq.${telefone},telefone.eq.${rawOnly}`).maybeSingle()
    if (!user) { showToast('Telefone não encontrado no sistema', 'error'); return }

    setSendingRecover(true)
    try {
      const token = await generateLoginToken(user.telefone)
      const res = await fetch(WEBHOOK_RECOVER_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          telefone: user.telefone,
          nome: user.nome,
          token,
          link_recuperacao: `${window.location.origin}/?recover=${token}`
        })
      })
      if (!res.ok) throw new Error('Falha no envio')
      showToast('Instruções enviadas para seu WhatsApp!')
      setShowForgot(false)
      setForgotPhone('')
    } catch (e) {
      console.error('Erro ao enviar recuperação:', e)
      showToast('Erro ao enviar mensagens. Tente novamente.', 'error')
    } finally {
      setSendingRecover(false)
    }
  }

  const saveNewPassword = async () => {
    if (!recoverNewPassword || recoverNewPassword.length < 3) {
      showToast('A senha deve ter pelo menos 3 caracteres', 'error')
      return
    }

    const norm = normTel(recoverTelefone)
    const rawOnly = norm.replace(/^55/, '')
    const { data: user } = await supabase.from('usuarios').select('*').or(`telefone.eq.${norm},telefone.eq.${rawOnly}`).maybeSingle()

    if (!user) {
      showToast('Usuário não encontrado', 'error')
      return
    }

    const payload = {
      ...user,
      id: user.id,
      telefone: user.telefone,
      nome: user.nome,
      email: user.email || '',
      endereco: { ...(user.endereco || {}), senha: recoverNewPassword }
    }

    const saved = await saveUserViaWebhook(payload)
    if (!saved) { showToast('Erro ao salvar nova senha no servidor. Tente novamente.', 'error'); return }

    showToast('Senha redefinida com sucesso! Faça login com sua nova senha.')
    setShowRecoverPassword(false)
    setRecoverTelefone('')
    setRecoverNewPassword('')
    setShowLogin(true)
  }

  const saveRequiredAddress = async () => {
    if (!currentUser || (!currentUser.id && !currentUser.telefone)) {
      showToast('Sessão inválida. Faça login novamente.', 'error')
      setShowAddressRequired(false)
      setCurrentUser(null)
      return
    }
    const addr = addressRequiredEndereco
    if (!addr.cep || !addr.cidade || !addr.rua || !addr.numero) { showToast('Preencha CEP, cidade, rua e número', 'error'); return }
    setSavingAddress(true)
    try {
      const updated = {
        id: currentUser.id,
        telefone: currentUser.telefone,
        nome: currentUser.nome || '',
        email: currentUser.email || '',
        cpf: currentUser.cpf || currentUser.endereco?.cpf || '',
        endereco: { ...(currentUser?.endereco || {}), ...addr }
      }
      const saved = await saveUserViaWebhook(updated)
      if (!saved) throw new Error('Erro ao salvar endereço no servidor')
      setCurrentUser(saved)
      setShowAddressRequired(false)
      showToast('Endereço salvo com sucesso!')
      navigate('/')
    } catch (e) {
      console.error('Erro ao salvar endereço:', e)
      showToast('Erro ao salvar endereço', 'error')
    } finally {
      setSavingAddress(false)
    }
  }

  const saveAddressEdit = async () => {
    if (!currentUser || (!currentUser.id && !currentUser.telefone)) {
      showToast('Sessão inválida. Faça login novamente.', 'error')
      setShowAddressEdit(false)
      setCurrentUser(null)
      return
    }
    const addr = addressEditEndereco
    if (!addr.cep || !addr.cidade || !addr.rua || !addr.numero) { showToast('Preencha CEP, cidade, rua e número', 'error'); return }
    setSavingAddress(true)
    try {
      const updated = {
        id: currentUser.id,
        telefone: currentUser.telefone,
        nome: currentUser.nome || '',
        email: currentUser.email || '',
        cpf: currentUser.cpf || currentUser.endereco?.cpf || '',
        endereco: { ...(currentUser?.endereco || {}), ...addr }
      }
      const saved = await saveUserViaWebhook(updated)
      if (!saved) throw new Error('Erro ao salvar endereço no servidor')
      setCurrentUser(saved)
      setShowAddressEdit(false)
      showToast('Endereço atualizado!')
    } catch (e) {
      console.error('Erro ao salvar endereço:', e)
      showToast('Erro ao salvar endereço', 'error')
    } finally {
      setSavingAddress(false)
    }
  }

  const parseAddress = (addr) => {
    if (!addr) return { cep: '', estado: '', cidade: '', bairro: '', rua: '', numero: '', complemento: '' }
    if (typeof addr === 'string') return { cep: '', estado: '', cidade: '', bairro: '', rua: addr, numero: '', complemento: '' }
    return {
      cep: addr.cep || '',
      estado: addr.estado || '',
      cidade: addr.cidade || '',
      bairro: addr.bairro || '',
      rua: addr.rua || '',
      numero: addr.numero || '',
      complemento: addr.complemento || ''
    }
  }

  const autoLoginOuRegistro = async () => {
    // 1. Se o usuário já está logado na sessão, NUNCA duplica usuário
    if (currentUser && currentUser.id) {
      const rawTel = customer.telefone || currentUser.telefone || ''
      const cleanTel = normTel(rawTel) || currentUser.telefone
      const baseEnd = parseAddress(currentUser.endereco)
      const currentEnd = parseAddress(customer.endereco)
      const mergedEnd = { ...baseEnd, ...currentEnd }
      const payload = {
        ...currentUser,
        id: currentUser.id,
        telefone: normTel(currentUser.telefone || cleanTel),
        nome: (customer.nome || currentUser.nome || '').trim(),
        email: (customer.email || currentUser.email || '').trim(),
        endereco: { ...mergedEnd, cpf: (customer.cpf || currentUser.cpf || mergedEnd.cpf || '').trim() }
      }
      try {
        const saved = await saveUserViaWebhook(payload)
        const userToSet = saved || payload
        setCurrentUser(userToSet)
        safeSetItem(LS_SESSAO, userToSet)
        return userToSet
      } catch (e) {
        console.warn('Erro ao atualizar usuário logado:', e)
        return currentUser
      }
    }

    // 2. Se não está logado, busca no banco por telefone antes de criar
    const rawTel = customer.telefone || ''
    const telefone = normTel(rawTel)
    if (!telefone) { showToast('Informe seu telefone', 'error'); return null }

    const rawOnly = telefone.replace(/^55/, '')
    const { data: existente } = await supabase.from('usuarios').select('*').or(`telefone.eq.${telefone},telefone.eq.${rawOnly},telefone.eq.55${rawOnly}`).maybeSingle()

    if (existente) {
      const senha = existente.endereco?.senha
      if (senha && senha.trim()) {
        if (!customer.senha || !customer.senha.trim()) {
          setPhoneRegistered(true)
          setRegisteredUserName(existente.nome || '')
          setRegisteredUserHasSenha(true)
          showToast('Este telefone já está cadastrado. Informe a senha da sua conta para continuar.', 'error')
          return null
        }
        if (customer.senha.trim() !== senha.trim()) {
          setPhoneRegistered(true)
          setRegisteredUserName(existente.nome || '')
          setRegisteredUserHasSenha(true)
          showToast('Senha incorreta para este telefone cadastrado. Verifique ou recupere sua senha.', 'error')
          return null
        }
      } else {
        if (customer.senha && customer.senha.trim()) {
          if (!existente.endereco) existente.endereco = {}
          existente.endereco.senha = customer.senha.trim()
        }
      }

      const baseEnd = parseAddress(existente.endereco)
      const currentEnd = parseAddress(customer.endereco)
      const endereco = { ...baseEnd, ...currentEnd }
      if (customer.senha && customer.senha.trim()) endereco.senha = customer.senha.trim()

      const payload = {
        id: existente.id,
        telefone: normTel(existente.telefone || telefone),
        nome: (customer.nome || existente.nome || '').trim(),
        email: (customer.email || existente.email || '').trim(),
        endereco: { ...endereco, cpf: (customer.cpf || existente.cpf || endereco.cpf || '').trim() }
      }
      const saved = await saveUserViaWebhook(payload)
      const userToSet = saved || payload
      setCurrentUser(userToSet)
      safeSetItem(LS_SESSAO, userToSet)
      showToast(`Bem-vindo de volta, ${userToSet.nome}!`)
      return userToSet
    }

    // 3. Usuário verdadeiramente novo
    const chosenSenha = (customer.senha || '').trim() ||
      (customer.cpf ? customer.cpf.replace(/\D/g, '').slice(-4) : '') ||
      telefone.slice(-4) || '123456'

    try {
      const payload = {
        telefone,
        nome: (customer.nome || 'Cliente').trim(),
        email: (customer.email || '').trim(),
        endereco: {
          ...parseAddress(customer.endereco),
          cpf: (customer.cpf || '').trim(),
          senha: chosenSenha,
          origem: 'Registro do Site'
        }
      }
      const saved = await saveUserViaWebhook(payload)
      const userToSet = saved || payload
      setCurrentUser(userToSet)
      safeSetItem(LS_SESSAO, userToSet)
      return userToSet
    } catch (e) {
      console.error('Erro autoLoginOuRegistro:', e)
      showToast('Erro ao criar cadastro', 'error')
      return null
    }
  }

  const getCartKey = (pId, variants) => {
    if (!variants || Object.keys(variants).length === 0) return String(pId)
    return `${pId}-${Object.values(variants).join('-')}`
  }

  const addToCart = useCallback((p, variantSelections, customQty = 1) => {
    const vSel = variantSelections || selectedVariants[p.id] || {}
    const cartKey = getCartKey(p.id, vSel)
    const variantLabel = Object.values(vSel).filter(Boolean).join(', ')
    const displayName = variantLabel ? `${p.nome} (${variantLabel})` : p.nome
    const addCount = Math.max(1, parseInt(customQty, 10) || 1)
    setCart(prev => {
      const existing = prev[cartKey]
      if (existing) {
        const nextQty = existing.qty + addCount
        if (nextQty > p.estoque && p.estoque > 0) {
          showToast('Estoque máximo atingido!', 'error')
          return { ...prev, [cartKey]: { ...existing, qty: p.estoque } }
        }
        return { ...prev, [cartKey]: { ...existing, qty: nextQty } }
      }
      const initialQty = (p.estoque > 0 && addCount > p.estoque) ? p.estoque : addCount
      if (p.estoque > 0 && addCount > p.estoque) {
        showToast('Estoque máximo atingido!', 'error')
      }
      return { ...prev, [cartKey]: { id: p.id, cartKey, nome: p.nome, displayName, preco: p.preco, preco_custo: p.preco_custo != null ? Number(p.preco_custo) : null, imagem: p.imagem, qty: initialQty, estoque: p.estoque, variantes: vSel, semDevolucao: !!p.semDevolucao } }
    })
    showToast(`${displayName.substring(0, 40)} (${addCount}x) adicionado ao carrinho`)
  }, [showToast, selectedVariants])

  const removeFromCart = useCallback((cartKey) => {
    setCart(prev => {
      const item = prev[cartKey]
      if (!item) return prev
      if (item.qty <= 1) { const { [cartKey]: _, ...rest } = prev; return rest }
      return { ...prev, [cartKey]: { ...item, qty: item.qty - 1 } }
    })
  }, [])

  const deleteFromCart = useCallback((cartKey) => {
    setCart(prev => { const { [cartKey]: _, ...rest } = prev; return rest })
  }, [])

  const updateCartQty = useCallback((cartKey, newQty) => {
    if (newQty === '') {
      setCart(prev => prev[cartKey] ? { ...prev, [cartKey]: { ...prev[cartKey], qty: '' } } : prev)
      return
    }
    const val = parseInt(newQty, 10)
    if (isNaN(val) || val <= 0) {
      deleteFromCart(cartKey)
      return
    }
    setCart(prev => {
      const item = prev[cartKey]
      if (!item) return prev
      const clamped = (item.estoque > 0 && val > item.estoque) ? item.estoque : val
      if (item.estoque > 0 && val > item.estoque) {
        showToast('Estoque máximo atingido!', 'error')
      }
      return { ...prev, [cartKey]: { ...item, qty: clamped } }
    })
  }, [deleteFromCart, showToast])

  const iniciarCheckout = () => {
    if (cartItems.length === 0) {
      showToast('Seu carrinho está vazio', 'error')
      return
    }
    const end = parseAddress(currentUser?.endereco)
    const tel = currentUser?.telefone ? formatPhone(currentUser.telefone) : ''
    setCustomer({
      nome: currentUser?.nome || '',
      email: currentUser?.email || '',
      telefone: tel,
      senha: '',
      cpf: currentUser?.cpf || currentUser?.endereco?.cpf || '',
      endereco: end
    })
    setPhoneCheckLoading(false)
    setPhoneRegistered(false)
    setRegisteredUserName('')
    setRegisteredUserHasSenha(false)
    setPhoneChecked(false)
    setPagamento('aprazo')
    setConfirmaSemDevolucao(false)
    const temDados = !!(currentUser && currentUser.nome && currentUser.telefone)
    setCheckout(temDados ? 'payment' : 'info')
    setCartOpen(false)
  }

  const buildOrderLink = (orderId) => `${window.location.origin}${window.location.pathname}?pedido=${orderId}`

  const buildWhatsAppMsg = (order) => {
    const link = buildOrderLink(order.id)
    const nome = order.customer?.nome || 'Cliente'
    const id = `#${order.id.toString().slice(-6)}`
    const statusLabel = order.status === 'pre-pedido' ? 'Pré-pedido Recebido' : 'Pedido Enviado'
    const formatDate = (str) => {
      if (!str) return '—'
      const d = new Date(String(str).length <= 10 ? str + 'T12:00:00' : str)
      return isNaN(d.getTime()) ? '—' : d.toLocaleDateString('pt-BR')
    }
    const formatTelefone = (tel) => {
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
    const formatEndereco = (end) => {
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
    const tel = formatTelefone(order.customer?.telefone || order.telefone)
    const end = formatEndereco(order.customer?.endereco || order.endereco)
    const msgDatas = `📅 Data do pedido: ${formatDate(order.date || order.dataInicio || order.createdAt)}\n📅 Vencimento: ${formatDate(order.dataVencimento)}\n📞 Telefone: ${tel}\n🏠 Endereço: ${end}`

    const formatBr = (val) => Number(val || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

    const formatItemRow = (i) => {
      const unitPrice = formatBr(i.preco)
      const itemTotal = formatBr((Number(i.preco) || 0) * (Number(i.qty) || 0))
      return `  • ${i.nome} — ${i.qty}x *R$ ${unitPrice}* = *R$ ${itemTotal}*`
    }

    const msgItems = (order.items || []).map(formatItemRow).join('\n\n')
    const totalQty = (order.items || []).reduce((s, i) => s + (Number(i.qty) || 0), 0)
    const totalVal = formatBr(order.total)

    return `🆕 *${statusLabel}* 🆕\n━━━━━━━━━━━━━━━━━━\n📋 Pedido: ${id}\n👤 Cliente: ${nome}\n${msgDatas}\n━━━━━━━━━━━━━━━━━━\n${msgItems}\n━━━━━━━━━━━━━━━━━━\n📦 *Total de itens: ${totalQty}*\n💰 *Valor Total: R$ ${totalVal}*\n━━━━━━━━━━━━━━━━━━\n${statusLabel}\n━━━━━━━━━━━━━━━━━━\n🔗 Acompanhe: ${link}`
  }

  const sendOrderWebhook = (order) => {
    const rawPhone = order.customer?.telefone || ''
    const telefone = normTel(rawPhone)
    const customer = { ...order.customer, telefone }
    const whatsappMessage = buildWhatsAppMsg(order)

    // 1. Webhook geral do pedido
    fetch(WEBHOOK_URL, {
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
          status: order.status,
          pagamento: order.pagamento,
          total: order.total,
          totalAvista: order.totalAvista != null ? order.totalAvista : order.total_avista,
          totalAprazo: order.totalAprazo != null ? order.totalAprazo : order.total_aprazo,
          total_avista: order.total_avista != null ? order.total_avista : order.totalAvista,
          total_aprazo: order.total_aprazo != null ? order.total_aprazo : order.totalAprazo,
          customer,
          items: (order.items || order.itens || []).map(i => ({
            id: i.id,
            nome: i.displayName || i.nome,
            qty: i.qty,
            preco: i.preco,
            tipo: i.tipo || 'aprazo',
            foto: i.foto || i.imagem || ''
          }))
        }
      })
    }).catch(() => {})

    // 2. Notificação espelho para os números administradores
    ADMIN_NOTIFY_PHONES.forEach(adminTel => {
      fetch(WHATSAPP_FORCE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          telefone: adminTel,
          message: `🔔 *[NOVO PEDIDO - THSM DISTRIBUIDORA]*\n\n${whatsappMessage}`
        })
      }).catch(() => {})
    })
  }

  const finalizarCheckout = async () => {
    if (checkoutSubmitting) return
    if (!cartItems.length) {
      showToast('Seu carrinho está vazio', 'error')
      return
    }

    setCheckoutSubmitting(true)
    try {
      const user = await autoLoginOuRegistro()
      if (!user) {
        return
      }

      const items = cartItems.map(i => {
        const p = (produtosMerged || []).find(x => x.id === i.id || String(x.id) === String(i.id))
        const custo = (i.preco_custo != null && i.preco_custo !== '') ? Number(i.preco_custo) : (p?.preco_custo != null ? Number(p.preco_custo) : null)
        const preco = Number(i.preco) || Number(p?.preco) || 0
        const foto = i.foto || i.imagem || p?.imagem || p?.foto || ''
        const nome = i.displayName || i.nome || p?.nome || 'Produto'
        return {
          ...i,
          id: p?.id || i.id,
          nome,
          preco,
          preco_custo: custo,
          foto,
          imagem: foto,
          tipo: 'aprazo'
        }
      })

      const total = items.reduce((s, i) => s + (Number(i.preco) || 0) * (Number(i.qty) || 0), 0)
      const telefone = normTel(customer.telefone || user.telefone)
      const userId = user.id || null
      const order = {
        id: Date.now(),
        user_id: userId,
        date: new Date().toISOString().split('T')[0],
        customer: {
          nome: (customer.nome || user.nome || 'Cliente').trim(),
          email: (customer.email || user.email || '').trim(),
          telefone,
          cpf: (customer.cpf || user.cpf || user.endereco?.cpf || '').trim(),
          endereco: customer.endereco || user.endereco || {}
        },
        items,
        itens: items,
        pagamento: pagamento || 'aprazo',
        total_avista: 0,
        total_aprazo: total,
        totalAvista: 0,
        totalAprazo: total,
        total,
        status: 'pre-pedido',
        pre_approved_at: null,
        created_at: new Date().toISOString()
      }

      await upsertOrder({ ...order, user_id: userId })
      setCart({})
      try { localStorage.removeItem(LS_CART) } catch {}
      setCheckout(null)
      showToast('Pedido enviado com sucesso!')
      navigate('/minha-conta')
      sendOrderWebhook(order)
    } catch (err) {
      console.error('Erro ao finalizar checkout:', err)
      showToast('Erro ao processar o pedido. Tente novamente.', 'error')
    } finally {
      setCheckoutSubmitting(false)
    }
  }

  const formatPhone = (v) => {
    if (!v) return ''
    let digits = String(v).replace(/\D/g, '')
    if (!digits) return ''

    while (digits.startsWith('5555')) {
      digits = digits.slice(2)
    }
    while (digits.startsWith('55') && digits.length > 11) {
      digits = digits.slice(2)
    }
    if (digits.length === 11 && digits.startsWith('55')) {
      const nextDdd = parseInt(digits.slice(2, 4), 10)
      if (nextDdd >= 11 && nextDdd <= 99 && digits.slice(4, 5) === '9') {
        digits = digits.slice(2)
      }
    }

    const nums = digits.slice(0, 11)
    if (nums.length <= 2) return nums ? `(${nums}` : ''
    if (nums.length <= 6) return `(${nums.slice(0, 2)}) ${nums.slice(2)}`
    if (nums.length <= 10) return `(${nums.slice(0, 2)}) ${nums.slice(2, 6)}-${nums.slice(6)}`
    return `(${nums.slice(0, 2)}) ${nums.slice(2, 7)}-${nums.slice(7)}`
  }

  const checkCustomerPhoneStatus = async (phoneValue) => {
    const digits = String(phoneValue || '').replace(/\D/g, '')
    if (digits.length < 10) {
      setPhoneRegistered(false)
      setRegisteredUserName('')
      setRegisteredUserHasSenha(false)
      setPhoneChecked(false)
      setPhoneCheckLoading(false)
      return
    }

    setPhoneCheckLoading(true)
    try {
      const res = await checkPhoneExists(phoneValue)
      setPhoneChecked(true)
      if (res && res.exists && res.user) {
        setPhoneRegistered(true)
        setRegisteredUserName(res.user.nome || '')
        setRegisteredUserHasSenha(Boolean(res.user.hasSenha))
        setCustomer(prev => ({
          ...prev,
          nome: prev.nome || res.user.nome || '',
          email: prev.email || res.user.email || '',
          cpf: prev.cpf || res.user.cpf || '',
          endereco: {
            ...prev.endereco,
            ...(res.user.endereco || {})
          }
        }))
      } else {
        setPhoneRegistered(false)
        setRegisteredUserName('')
        setRegisteredUserHasSenha(false)
      }
    } catch (err) {
      console.warn('Erro ao verificar telefone:', err)
    } finally {
      setPhoneCheckLoading(false)
    }
  }

  const handleCustomerPhoneChange = (val) => {
    const formatted = formatPhone(val)
    setCustomer(prev => ({ ...prev, telefone: formatted }))

    const digits = formatted.replace(/\D/g, '')
    if (digits.length < 10) {
      setPhoneRegistered(false)
      setRegisteredUserName('')
      setRegisteredUserHasSenha(false)
      setPhoneChecked(false)
    }

    if (phoneCheckTimeoutRef.current) {
      clearTimeout(phoneCheckTimeoutRef.current)
    }

    if (digits.length >= 10) {
      phoneCheckTimeoutRef.current = setTimeout(() => {
        checkCustomerPhoneStatus(formatted)
      }, 600)
    }
  }

  const handleCustomerPhoneBlur = () => {
    if (phoneCheckTimeoutRef.current) {
      clearTimeout(phoneCheckTimeoutRef.current)
    }
    const digits = (customer.telefone || '').replace(/\D/g, '')
    if (digits.length >= 10) {
      checkCustomerPhoneStatus(customer.telefone)
    }
  }

  // Página dedicada de instalação do PWA (/installapp ou #/installapp)
  if (route === 'installapp') {
    const goTo = (hashPath) => {
      if (window.location.pathname !== '/') {
        window.history.replaceState({}, '', '/' + '#' + hashPath)
      } else {
        window.location.hash = hashPath
      }
      setRoute(getRouteFromHash())
    }
    return (
      <Suspense fallback={<div className="loading-container" style={{ padding: '3rem', textAlign: 'center' }}><i className="fa-solid fa-spinner fa-spin fa-2x"></i></div>}>
        <InstallApp onVoltar={() => goTo('/')} onIrAdmin={() => goTo('/admin/pedidos')} />
      </Suspense>
    )
  }

  // Landing page
  if (route === 'landing') {
    return (
      <Suspense fallback={<div className="loading-container" style={{ padding: '3rem', textAlign: 'center' }}><i className="fa-solid fa-spinner fa-spin fa-2x"></i></div>}>
        <LandingPage onVerCatalogo={() => navigate('/')} />
      </Suspense>
    )
  }

  // Kit view
  if (route === 'kit') {
    const kitId = window.location.hash.replace(/^#\/kit\//, '').split('/')[0] || ''
    const allKits = (() => { try { return JSON.parse(localStorage.getItem('thsm_kits') || '[]') } catch { return [] } })()
    const kit = allKits.find(k => k.id === kitId)
    return (
      <Suspense fallback={<div className="loading-container" style={{ padding: '3rem', textAlign: 'center' }}><i className="fa-solid fa-spinner fa-spin fa-2x"></i></div>}>
        <KitPage kit={kit} produtos={produtosMerged} onVoltar={() => navigate('/')} />
      </Suspense>
    )
  }

  // Admin & UserDash views
  if (route === 'admin' && adminAuth?.loggedIn) {
    return (
      <Suspense fallback={<div className="admin-loading-screen" style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: '1rem', background: '#0f172a', color: '#f8fafc' }}><i className="fa-solid fa-spinner fa-spin fa-2x"></i><span>Carregando Painel Administrativo THSM...</span></div>}>
        <Admin produtos={produtosMerged} refreshProducts={fetchProductsDB} onVoltar={() => { navigate('/'); localStorage.removeItem(LS_ADMIN); setAdminAuth(null) }} />
      </Suspense>
    )
  }

  if (route === 'userdash') {
    return (
      <Suspense fallback={<div className="loading-container" style={{ padding: '3rem', textAlign: 'center' }}><i className="fa-solid fa-spinner fa-spin fa-2x"></i></div>}>
        <UserDashboard
          produtos={produtosMerged}
          onVoltar={() => navigate('/')}
          initialOrderId={initialOrderId}
          currentUser={currentUser}
          onUpdateUser={setCurrentUser}
        />
      </Suspense>
    )
  }

  // Catálogo Neutro / Sem Marca (White-Label)
  if (route === 'neutral-catalog') {
    return (
      <Suspense fallback={<div className="loading-container" style={{ padding: '3rem', textAlign: 'center' }}><i className="fa-solid fa-spinner fa-spin fa-2x"></i></div>}>
        <NeutralCatalog
          produtos={produtosMerged}
          onVoltar={() => navigate('/')}
        />
      </Suspense>
    )
  }

  return (
    <div className="app">
      {toast && (
        <div className={`toast toast-${toast.type}`}>
          <i className={`fa-solid ${toast.type === 'success' ? 'fa-check-circle' : 'fa-exclamation-circle'}`}></i>
          {toast.msg}
        </div>
      )}

      {/* HEADER */}
      <header className="header">
        <div className="header-inner">
          <div className="header-brand">
            <div className="brand-icon"><img src="/thsmdistribuidora.webp" alt="THSM" style={{ width: '100%', height: '100%', objectFit: 'contain', borderRadius: '6px' }} /></div>
            <div>
              <h1>THSM Distribuidora</h1>
              <span className="header-sub">Catálogo de Produtos</span>
            </div>
          </div>
          <div className="header-actions">
            {currentUser ? (
              <div className="user-menu">
                <button className="user-btn" onClick={() => navigate('/minha-conta')} title="Meus Pedidos">
                  <i className="fa-solid fa-user"></i>
                  <span className="user-name">{(currentUser.nome || 'Usuário').split(' ')[0]}</span>
                </button>
                <button className="user-logout" onClick={logout} title="Sair">
                  <i className="fa-solid fa-right-from-bracket"></i>
                </button>
              </div>
            ) : (
              <>
                <button className="user-btn" onClick={() => setShowLogin(true)} title="Entrar">
                  <i className="fa-solid fa-user"></i>
                  <span className="user-name">Entrar</span>
                </button>
                <button className="admin-login-link" onClick={() => setShowAdminLogin(true)} title="Admin">
                  <i className="fa-solid fa-lock"></i>
                </button>
              </>
            )}
            <button className="cart-btn" onClick={() => setCartOpen(true)}>
              <i className="fa-solid fa-bag-shopping"></i>
              {cartCount > 0 && <span className="cart-badge">{cartCount}</span>}
            </button>
          </div>
        </div>
        {currentUser?.endereco?.cidade && (
          <div className="header-address-row">
            <button className="header-address-btn" onClick={() => { setAddressEditEndereco({ cep: currentUser.endereco.cep || '', estado: currentUser.endereco.estado || '', cidade: currentUser.endereco.cidade || '', bairro: currentUser.endereco.bairro || '', rua: currentUser.endereco.rua || '', numero: currentUser.endereco.numero || '', complemento: currentUser.endereco.complemento || '' }); setShowAddressEdit(true) }} title="Alterar endereço">
              <i className="fa-solid fa-location-dot"></i>
              <span>{currentUser.endereco.cidade}{currentUser.endereco.bairro ? `, ${currentUser.endereco.bairro}` : ''}</span>
            </button>
          </div>
        )}
      </header>

      {/* FILTERS */}
      <div className="filters-bar">
        <div className="filters-inner">
          <div className="search-box">
            <i className="fa-solid fa-magnifying-glass"></i>
            <input type="text" placeholder="Buscar produto..." value={search} onChange={e => setSearch(e.target.value)} />
            {search && <button className="search-clear" onClick={() => setSearch('')}><i className="fa-solid fa-xmark"></i></button>}
          </div>
          <button className={`toggle-filters ${showFilters ? 'active' : ''}`} onClick={() => setShowFilters(!showFilters)}>
            <i className="fa-solid fa-sliders"></i> Filtros
            {activeFiltersCount > 0 && <span className="cat-filter-count">{activeFiltersCount}</span>}
          </button>
          <div className="sort-box">
            <i className="fa-solid fa-arrow-down-wide-short"></i>
            <select value={sortBy} onChange={e => setSortBy(e.target.value)}>
              <option value="nome-asc">Nome A-Z</option>
              <option value="nome-desc">Nome Z-A</option>
              <option value="preco-asc">Menor Preço</option>
              <option value="preco-desc">Maior Preço</option>
            </select>
          </div>
          <span className="result-count">{filtered.length} produto{filtered.length !== 1 ? 's' : ''}</span>
        </div>
        {showFilters && (
          <div className="filters-extended">
            <div className="filters-extended-inner">
              <div className="filters-panel-header">
                <div className="fph-title">
                  <i className="fa-solid fa-sliders"></i>
                  <span>Filtros do Catálogo</span>
                  {activeFiltersCount > 0 && <span className="fph-badge">{activeFiltersCount} ativo(s)</span>}
                </div>
                {activeFiltersCount > 0 && (
                  <button className="fph-clear-btn" onClick={clearAllFilters}>
                    <i className="fa-solid fa-rotate-left"></i> Limpar filtros
                  </button>
                )}
              </div>

              <div className="filters-grid">
                {/* 1. Categorias */}
                <div className="filter-card">
                  <span className="filter-card-title"><i className="fa-solid fa-tags"></i> Categoria</span>
                  <div className="filter-pills-wrap">
                    {categorias.map(cat => (
                      <button
                        key={cat}
                        className={`filter-chip ${categoria === cat ? 'active' : ''}`}
                        onClick={() => setCategoria(cat)}
                      >
                        {cat === 'TODOS' ? 'Todas as Categorias' : cat}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 2. Faixa de Preço Inteligente */}
                <div className="filter-card">
                  <span className="filter-card-title"><i className="fa-solid fa-dollar-sign"></i> Faixa de Preço</span>
                  <div className="price-inputs-row">
                    <div className="price-input-box">
                      <span>R$</span>
                      <input
                        type="number"
                        placeholder="Mínimo"
                        value={priceRange[0] === 0 ? '' : priceRange[0]}
                        onChange={e => {
                          const val = Math.max(0, Number(e.target.value) || 0)
                          setPriceRange([val, priceRange[1]])
                        }}
                      />
                    </div>
                    <span className="price-sep">até</span>
                    <div className="price-input-box">
                      <span>R$</span>
                      <input
                        type="number"
                        placeholder="Máximo"
                        value={priceRange[1] >= priceMax ? '' : priceRange[1]}
                        onChange={e => {
                          const val = e.target.value === '' ? priceMax : Number(e.target.value)
                          setPriceRange([priceRange[0], val])
                        }}
                      />
                    </div>
                  </div>
                  <div className="price-quick-pills">
                    {[
                      { label: 'Todos', range: [0, priceMax || 5000] },
                      { label: 'Até R$ 50', range: [0, 50] },
                      { label: 'R$ 50 - 150', range: [50, 150] },
                      { label: 'R$ 150 - 300', range: [150, 300] },
                      { label: 'R$ 300+', range: [300, priceMax || 5000] },
                    ].map(f => (
                      <button
                        key={f.label}
                        className={`price-pill ${priceRange[0] === f.range[0] && priceRange[1] === f.range[1] ? 'active' : ''}`}
                        onClick={() => setPriceRange(f.range)}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 3. Disponibilidade de Estoque */}
                <div className="filter-card">
                  <span className="filter-card-title"><i className="fa-solid fa-boxes-stacked"></i> Estoque</span>
                  <div className="filter-pills-wrap">
                    <button
                      className={`filter-chip ${!onlyInStock ? 'active' : ''}`}
                      onClick={() => setOnlyInStock(false)}
                    >
                      Todos os produtos
                    </button>
                    <button
                      className={`filter-chip ${onlyInStock ? 'active' : ''}`}
                      onClick={() => setOnlyInStock(true)}
                    >
                      <i className="fa-solid fa-circle-check" style={{ color: '#16A34A' }}></i> Pronta Entrega
                    </button>
                  </div>
                </div>

                {/* 4. Política de Devolução / Encomenda */}
                <div className="filter-card">
                  <span className="filter-card-title"><i className="fa-solid fa-truck-ramp-box"></i> Tipo de Item</span>
                  <div className="filter-pills-wrap">
                    <button
                      className={`filter-chip ${tipoDevolucao === 'todos' ? 'active' : ''}`}
                      onClick={() => setTipoDevolucao('todos')}
                    >
                      Todos os itens
                    </button>
                    <button
                      className={`filter-chip ${tipoDevolucao === 'com' ? 'active' : ''}`}
                      onClick={() => setTipoDevolucao('com')}
                    >
                      <i className="fa-solid fa-rotate-left" style={{ color: '#2563EB' }}></i> Com Devolução
                    </button>
                    <button
                      className={`filter-chip ${tipoDevolucao === 'sem' ? 'active' : ''}`}
                      onClick={() => setTipoDevolucao('sem')}
                    >
                      <i className="fa-solid fa-building" style={{ color: '#D97706' }}></i> Sob Encomenda
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* QUICK CATS */}
      <div className="quick-cats">
        {categorias.slice(0, 12).map(cat => (
          <button key={cat} className={`qc-btn ${categoria === cat ? 'active' : ''}`} onClick={() => setCategoria(cat)}>
            {cat === 'TODOS' ? <><i className="fa-solid fa-border-all"></i> Todos</> : cat}
          </button>
        ))}
      </div>

      {/* MAIN */}
      <main className="main">
        {paginated.length === 0 ? (
          <div className="empty">
            <i className="fa-solid fa-box-open"></i>
            <h3>Nenhum produto encontrado</h3>
            <p>Tente ajustar os filtros ou termos de busca</p>
            <button className="btn-clear" onClick={() => { setSearch(''); setCategoria('TODOS'); setPriceRange([priceMin, priceMax]); setOnlyInStock(false); setSortBy('nome-asc') }}>
              <i className="fa-solid fa-rotate"></i> Limpar Filtros
            </button>
          </div>
        ) : (
          <>
            <div className="grid">
              {paginated.map((p, i) => (
                <div key={p.id} className="card" style={{ animationDelay: `${(i % ITEMS_PER_PAGE) * 25}ms` }}>
                  <div className="card-img" onClick={() => setSelected(p)}>
                    {p.imagem && !imageErrors[p.id] ? (
                      <img src={formatImageUrl(p.imagem)} alt={p.nome} loading="lazy" onError={() => handleImageError(p.id)} />
                    ) : (
                      <div className="card-img-fallback"><i className="fa-solid fa-image"></i></div>
                    )}
                    <div className="card-badges">
                      {p.estoque <= 0 ? <span className="badge out">Indisponível</span>
                        : p.estoque <= 5 ? <span className="badge low">Últimas {p.estoque}</span>
                        : <span className="badge in">Disponível</span>}
                      {p.semDevolucao && <span className="badge nodev">SEM DEVOLUÇÃO</span>}
                    </div>
                    <div className="card-cat-tag">{p.categoria}</div>
                  </div>
                  <div className="card-body">
                    <h3 className="card-title" onClick={() => setSelected(p)}>{p.nome}</h3>
                    <div className="card-price">{formatPreco(p.preco)}</div>
                    {Object.keys(getProdVariants(p)).length > 0 && (
                      <div className="card-variants-hint" style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginBottom: '0.35rem', textAlign: 'center' }}>
                        <i className="fa-solid fa-tag"></i> {Object.keys(getProdVariants(p)).join(', ')}
                      </div>
                    )}
                    <button className={`btn-add ${cart[p.id] ? 'in-cart' : ''}`} onClick={() => setSelected(p)} disabled={p.estoque <= 0}>
                      {cart[p.id] ? <><i className="fa-solid fa-check"></i> Adicionado</> : <><i className="fa-solid fa-plus"></i> Adicionar</>}
                    </button>
                  </div>
                </div>
              ))}
            </div>
            {totalPages > 1 && (
              <div className="pagination">
                <button className="page-btn" disabled={currentPage === 1} onClick={() => setCurrentPage(p => p - 1)}><i className="fa-solid fa-chevron-left"></i></button>
                <div className="page-numbers">
                  {Array.from({ length: Math.min(totalPages, 7) }, (_, i) => {
                    let p
                    if (totalPages <= 7) p = i + 1
                    else if (currentPage <= 4) p = i + 1
                    else if (currentPage >= totalPages - 3) p = totalPages - 6 + i
                    else p = currentPage - 3 + i
                    return <button key={p} className={`page-btn num ${currentPage === p ? 'active' : ''}`} onClick={() => setCurrentPage(p)}>{p}</button>
                  })}
                </div>
                <button className="page-btn" disabled={currentPage === totalPages} onClick={() => setCurrentPage(p => p + 1)}><i className="fa-solid fa-chevron-right"></i></button>
              </div>
            )}
          </>
        )}
      </main>

      {/* PRODUCT MODAL */}
      {selected && (
        <div className="overlay">
          <div className="modal" onClick={e => e.stopPropagation()}>
              <button className="modal-close" onClick={() => { setSelected(null); setSelectedVariants(prev => { const { [selected.id]: _, ...rest } = prev; return rest }) }}><i className="fa-solid fa-xmark"></i></button>
            <div className="modal-img">
              {selected.imagem && !imageErrors[selected.id] ? (
                <img src={formatImageUrl(selected.imagem)} alt={selected.nome} onError={() => handleImageError(selected.id)} />
              ) : (
                <div className="modal-img-fallback"><i className="fa-solid fa-image"></i></div>
              )}
            </div>
            <div className="modal-body">
              <span className="modal-cat">{selected.categoria}</span>
              <h2>{selected.nome}</h2>
              <div className="modal-price">{formatPreco(selected.preco)}</div>
              <div className="modal-stock">
                {selected.estoque > 0
                  ? <span className="stock-ok"><i className="fa-solid fa-circle-check"></i> {selected.estoque} em estoque</span>
                  : <span className="stock-no"><i className="fa-solid fa-circle-xmark"></i> Indisponível</span>}
              </div>
              {selected.semDevolucao && (
                <div className="modal-nodev">
                  <i className="fa-solid fa-triangle-exclamation"></i>
                  <strong>SEM DEVOLUÇÃO</strong>
                  <span>Este produto não possui troca nem devolução.</span>
                </div>
              )}
              {selected.descricao && (
                <div className="modal-desc">
                  <h4><i className="fa-solid fa-receipt"></i> Detalhes</h4>
                  <p>{selected.descricao}</p>
                </div>
              )}
              {Object.keys(getProdVariants(selected)).length > 0 && (
                <div className="modal-variants" style={{ marginBottom: '0.75rem' }}>
                  <h4 style={{ fontSize: '0.85rem', marginBottom: '0.5rem', color: 'var(--text-muted)' }}>
                    <i className="fa-solid fa-tags"></i> Variações
                  </h4>
                  {Object.entries(getProdVariants(selected)).map(([type, options]) => (
                    <div key={type} style={{ marginBottom: '0.5rem' }}>
                      <label style={{ fontSize: '0.78rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem', textTransform: 'uppercase' }}>{type}</label>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem' }}>
                        {options.map(opt => {
                          const current = selectedVariants[selected.id] || {}
                          const isSelected = current[type] === opt
                          return (
                            <button
                              key={opt}
                              className={`variant-chip ${isSelected ? 'active' : ''}`}
                              onClick={() => setSelectedVariants(prev => ({
                                ...prev,
                                [selected.id]: { ...(prev[selected.id] || {}), [type]: isSelected ? '' : opt }
                              }))}
                              style={{
                                padding: '0.3rem 0.65rem',
                                borderRadius: '20px',
                                border: `2px solid ${isSelected ? 'var(--accent)' : 'var(--border)'}`,
                                background: isSelected ? 'var(--accent-bg)' : 'white',
                                color: isSelected ? 'var(--accent)' : 'var(--text)',
                                fontSize: '0.8rem',
                                cursor: 'pointer',
                                fontWeight: isSelected ? 700 : 400,
                                transition: 'all 0.15s'
                              }}
                            >
                              {opt}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', marginTop: '1rem', marginBottom: '0.75rem', padding: '0.5rem 0.75rem', background: 'var(--surface, #f8fafc)', borderRadius: '8px', border: '1px solid var(--border)' }}>
                <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>Quantidade:</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <button
                    type="button"
                    className="qty-btn"
                    onClick={() => setModalQty(prev => Math.max(1, (parseInt(prev, 10) || 1) - 1))}
                    style={{ width: '32px', height: '32px' }}
                  >
                    <i className="fa-solid fa-minus"></i>
                  </button>
                  <input
                    type="number"
                    min="1"
                    max={selected.estoque > 0 ? selected.estoque : 9999}
                    value={modalQty}
                    onChange={e => {
                      const val = e.target.value
                      if (val === '') { setModalQty(''); return }
                      const n = parseInt(val, 10) || 1
                      const clamped = (selected.estoque > 0 && n > selected.estoque) ? selected.estoque : n
                      setModalQty(clamped)
                    }}
                    onBlur={() => { if (!modalQty || parseInt(modalQty, 10) <= 0) setModalQty(1) }}
                    title="Digite a quantidade desejada"
                    style={{
                      width: '55px',
                      height: '32px',
                      textAlign: 'center',
                      fontSize: '0.95rem',
                      fontWeight: 700,
                      border: '1px solid var(--border)',
                      borderRadius: '6px',
                      background: 'white',
                      color: 'var(--text)',
                      outline: 'none'
                    }}
                  />
                  <button
                    type="button"
                    className="qty-btn"
                    onClick={() => setModalQty(prev => {
                      const cur = parseInt(prev, 10) || 1
                      if (selected.estoque > 0 && cur >= selected.estoque) {
                        showToast('Estoque máximo!', 'error')
                        return cur
                      }
                      return cur + 1
                    })}
                    style={{ width: '32px', height: '32px' }}
                  >
                    <i className="fa-solid fa-plus"></i>
                  </button>
                </div>
              </div>
              <button className="btn-add modal-add" onClick={() => { addToCart(selected, null, modalQty); setSelected(null); setModalQty(1) }} disabled={selected.estoque <= 0}>
                <i className="fa-solid fa-bag-shopping"></i> Adicionar ao Carrinho
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CART DRAWER */}
      {cartOpen && (
        <div className="overlay cart-overlay" onClick={() => setCartOpen(false)}>
          <div className="cart-drawer active" onClick={e => e.stopPropagation()}>
            <div className="cart-header">
              <h2><i className="fa-solid fa-bag-shopping"></i> Carrinho</h2>
              <button className="cart-close" onClick={() => setCartOpen(false)}><i className="fa-solid fa-xmark"></i></button>
            </div>
            {cartItems.length === 0 ? (
              <div className="cart-empty">
                <i className="fa-solid fa-cart-plus"></i>
                <p>Seu carrinho está vazio</p>
                <span>Adicione produtos do catálogo</span>
              </div>
            ) : (
              <>
                <div className="cart-items">
                  {cartItems.map(item => (
                    <div key={item.cartKey || item.id} className="cart-item">
                      <div className="cart-item-img">
                        {item.imagem && !imageErrors[item.id]
                          ? <img src={formatImageUrl(item.imagem)} alt={item.nome} onError={() => handleImageError(item.id)} />
                          : <div className="cart-item-img-fallback"><i className="fa-solid fa-image"></i></div>}
                      </div>
                      <div className="cart-item-info">
                        <p className="cart-item-name">{item.displayName || item.nome}</p>
                        {item.variantes && Object.keys(item.variantes).length > 0 && (
                          <p className="cart-item-variants" style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                            {Object.entries(item.variantes).map(([k, v]) => `${k}: ${v}`).join(' | ')}
                          </p>
                        )}
                        <p className="cart-item-price">{formatPreco(item.preco)}</p>
                      </div>
                      <div className="cart-item-qty" style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                        <button type="button" className="qty-btn" onClick={() => removeFromCart(item.cartKey || item.id)}><i className="fa-solid fa-minus"></i></button>
                        <input
                          type="number"
                          min="1"
                          max={item.estoque > 0 ? item.estoque : 9999}
                          value={item.qty}
                          onChange={e => updateCartQty(item.cartKey || item.id, e.target.value)}
                          onBlur={e => {
                            if (!e.target.value || parseInt(e.target.value, 10) <= 0) {
                              updateCartQty(item.cartKey || item.id, 1)
                            }
                          }}
                          onClick={e => e.stopPropagation()}
                          title="Digite a quantidade"
                          style={{
                            width: '45px',
                            height: '26px',
                            textAlign: 'center',
                            fontSize: '0.85rem',
                            fontWeight: 700,
                            border: '1px solid var(--border)',
                            borderRadius: '4px',
                            background: 'white',
                            color: 'var(--text)',
                            outline: 'none',
                            padding: '0 2px'
                          }}
                        />
                        <button type="button" className="qty-btn" onClick={() => {
                          if (item.qty >= item.estoque && item.estoque > 0) { showToast('Estoque máximo!', 'error'); return }
                          setCart(prev => ({ ...prev, [item.cartKey || item.id]: { ...prev[item.cartKey || item.id], qty: Number(prev[item.cartKey || item.id].qty || 0) + 1 } }))
                        }}><i className="fa-solid fa-plus"></i></button>
                      </div>
                      <div className="cart-item-total">{formatPreco(item.preco * item.qty)}</div>
                      <button className="cart-item-remove" onClick={() => deleteFromCart(item.cartKey || item.id)}><i className="fa-solid fa-trash-can"></i></button>
                    </div>
                  ))}
                </div>
                {cartItems.length > 0 && (() => {
                  const cartCats = new Set(cartItems.map(i => i.categoria).filter(Boolean))
                  const related = produtosMerged
                    .filter(p => cartCats.has(p.categoria) && !cart[p.id] && p.preco > 0)
                    .slice(0, 5)
                  if (related.length === 0) return null
                  return (
                    <div className="cart-related">
                      <h4><i className="fa-solid fa-link"></i> Itens Relacionados</h4>
                      {related.map(p => (
                        <div key={p.id} className="cart-related-item">
                          <div className="cart-related-img">
                            {p.imagem
                              ? <img src={formatImageUrl(p.imagem)} alt={p.nome} onError={e => { e.target.style.display = 'none' }} />
                              : <i className="fa-solid fa-box"></i>}
                          </div>
                          <div className="cart-related-info">
                            <span className="cart-related-name">{p.nome}</span>
                            <span className="cart-related-price">{formatPreco(p.preco)}</span>
                          </div>
                          <button className="cart-related-add" onClick={() => {
                            setCart(prev => ({ ...prev, [p.id]: { id: p.id, nome: p.nome, preco: p.preco, preco_custo: p.preco_custo != null ? Number(p.preco_custo) : null, imagem: p.imagem, foto: p.foto, estoque: p.estoque, categoria: p.categoria, semDevolucao: !!p.semDevolucao, qty: 1 } }))
                            showToast(`${p.nome} adicionado ao carrinho!`, 'success')
                          }}><i className="fa-solid fa-plus"></i></button>
                        </div>
                      ))}
                    </div>
                  )
                })()}
                <div className="cart-footer">
                  <div className="cart-summary">
                    <span>Total</span>
                    <span className="cart-summary-price">{formatPreco(cartTotal)}</span>
                  </div>
                  <button className="btn-next" onClick={iniciarCheckout} style={{ width: '100%' }} disabled={cartItems.length === 0}>
                    <i className="fa-solid fa-bag-shopping"></i> Finalizar Pedido
                  </button>
                  <button className="btn-clear-cart" onClick={() => { setCart({}); try { localStorage.removeItem(LS_CART) } catch {}; showToast('Carrinho limpo', 'success') }}>
                    <i className="fa-solid fa-trash-can"></i> Limpar Carrinho
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* CHECKOUT MODAL */}
      {checkout && (
        <div className="overlay">
          <div className="modal checkout-modal" onClick={e => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setCheckout(null)}><i className="fa-solid fa-xmark"></i></button>
            <div className="checkout-steps">
              <span className={`step ${checkout === 'info' ? 'active' : ''} ${checkout !== 'info' ? 'done' : ''}`}>1. Dados</span>
              <span className={`step ${checkout === 'payment' ? 'active' : ''} ${checkout === 'review' ? 'done' : ''}`}>2. Pagamento</span>
              <span className={`step ${checkout === 'review' ? 'active' : ''}`}>3. Revisar</span>
            </div>

            {checkout === 'info' && (
              <div className="checkout-form">
                <h3><i className="fa-solid fa-user"></i> Dados do Cliente</h3>
                {currentUser && <p className="logged-msg"><i className="fa-solid fa-check-circle"></i> Logado como {currentUser.email}</p>}
                <div className="form-group">
                  <label>Nome completo *</label>
                  <input type="text" placeholder="Seu nome" value={customer.nome} onChange={e => setCustomer({ ...customer, nome: e.target.value })} />
                </div>
                <div className="form-group">
                  <label>CPF *</label>
                  <input type="text" placeholder="000.000.000-00" value={customer.cpf} onChange={e => setCustomer({ ...customer, cpf: e.target.value })} />
                </div>
                <div className="form-group">
                  <label>Telefone / WhatsApp *</label>
                  <input
                    type="text"
                    placeholder="(31) 99999-9999"
                    value={customer.telefone || ''}
                    onChange={e => handleCustomerPhoneChange(e.target.value)}
                    onBlur={handleCustomerPhoneBlur}
                  />
                  {phoneCheckLoading && (
                    <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', margin: '0.25rem 0 0' }}>
                      <i className="fa-solid fa-spinner fa-spin"></i> Verificando telefone no sistema...
                    </p>
                  )}
                  {!phoneCheckLoading && phoneRegistered && !currentUser && (
                    <div style={{ background: '#fef3c7', border: '1px solid #f59e0b', borderRadius: '8px', padding: '0.6rem 0.8rem', marginTop: '0.4rem' }}>
                      <p style={{ margin: 0, fontWeight: 600, color: '#92400e', fontSize: '0.82rem' }}>
                        <i className="fa-solid fa-triangle-exclamation"></i> Este telefone já possui cadastro {registeredUserName ? `(${registeredUserName})` : ''}!
                      </p>
                      <p style={{ margin: '0.25rem 0 0', fontSize: '0.78rem', color: '#78350f' }}>
                        Para continuar com este número, informe a senha da sua conta abaixo:
                      </p>
                    </div>
                  )}
                  {!phoneCheckLoading && phoneChecked && !phoneRegistered && customer.telefone.replace(/\D/g, '').length >= 10 && !currentUser && (
                    <p style={{ fontSize: '0.76rem', color: '#059669', margin: '0.25rem 0 0', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                      <i className="fa-solid fa-circle-check"></i> Número novo disponível para cadastro.
                    </p>
                  )}
                </div>
                <div className="form-group">
                  <label>Email <small>(opcional, para identificar sua conta)</small></label>
                  <input type="text" inputMode="email" placeholder="seu@email.com" value={customer.email} onChange={e => setCustomer({ ...customer, email: e.target.value })} disabled={!!currentUser?.email} />
                </div>
                <div className="form-group">
                  <label>Endereço de entrega</label>
                  <AddressForm value={customer.endereco} onChange={(addr) => setCustomer({ ...customer, endereco: addr })} />
                </div>
                {!currentUser && (
                  <div className="form-group">
                    <label>
                      {phoneRegistered ? 'Senha da sua conta *' : 'Senha para sua conta'}
                      <small>({phoneRegistered ? 'obrigatória pois este número já tem cadastro' : 'opcional, para acompanhar seus pedidos'})</small>
                    </label>
                    <input
                      type="password"
                      placeholder={phoneRegistered ? 'Digite a senha cadastrada da sua conta' : 'Crie sua senha (opcional)'}
                      value={customer.senha || ''}
                      onChange={e => setCustomer({ ...customer, senha: e.target.value })}
                    />
                    {phoneRegistered && (
                      <div style={{ textAlign: 'right', marginTop: '0.25rem' }}>
                        <button
                          type="button"
                          onClick={() => { setShowForgotPassword(true) }}
                          style={{ background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer', fontSize: '0.76rem' }}
                        >
                          <i className="fa-solid fa-key"></i> Esqueci minha senha
                        </button>
                      </div>
                    )}
                  </div>
                )}
                <p className="info-msg"><i className="fa-solid fa-info-circle"></i> Ao continuar, você cria ou acessa sua conta automaticamente.</p>
                <button
                  className="btn-next"
                  disabled={checkoutSubmitting || !customer.nome.trim() || !customer.telefone.trim() || !customer.cpf.trim()}
                  onClick={async () => {
                    if (checkoutSubmitting) return
                    setCheckoutSubmitting(true)
                    try {
                      const u = await autoLoginOuRegistro()
                      if (u) setCheckout('payment')
                    } finally {
                      setCheckoutSubmitting(false)
                    }
                  }}
                >
                  {checkoutSubmitting ? (
                    <><i className="fa-solid fa-spinner fa-spin"></i> Processando...</>
                  ) : (
                    <>Continuar <i className="fa-solid fa-arrow-right"></i></>
                  )}
                </button>
              </div>
            )}

            {checkout === 'payment' && (
              <div className="checkout-form">
                <h3><i className="fa-solid fa-credit-card"></i> Forma de Pagamento</h3>
                <div className="payment-options">
                  {[
                    { id: 'aprazo', icon: 'fa-calendar', label: 'A Prazo', desc: 'Pagar depois (no acerto)' },
                  ].map(p => (
                    <label key={p.id} className={`payment-option ${pagamento === p.id ? 'selected' : ''}`}>
                      <input type="radio" name="pagamento" value={p.id} checked={pagamento === p.id} onChange={() => setPagamento(p.id)} />
                      <div className="payment-content">
                        <i className={`fa-solid ${p.icon}`}></i>
                        <div>
                          <strong>{p.label}</strong>
                          <span>{p.desc}</span>
                        </div>
                        <span className="payment-tag">{formatPreco(cartTotal)}</span>
                      </div>
                    </label>
                  ))}
                </div>

                <div className="checkout-nav">
                  <button className="btn-back" disabled={checkoutSubmitting} onClick={() => setCheckout('info')}><i className="fa-solid fa-arrow-left"></i> Voltar</button>
                  <button className="btn-next" disabled={checkoutSubmitting} onClick={() => setCheckout('review')}>Revisar Pedido <i className="fa-solid fa-arrow-right"></i></button>
                </div>
              </div>
            )}

            {checkout === 'review' && (
              <div className="checkout-form">
                <h3><i className="fa-solid fa-check-circle"></i> Revisar Pedido</h3>
                <div className="review-section">
                  <h4><i className="fa-solid fa-user"></i> Cliente</h4>
                  <p><strong>Nome:</strong> {customer.nome}</p>
                  <p><strong>Email:</strong> {customer.email || '—'}</p>
                  <p><strong>Telefone:</strong> {customer.telefone}</p>
                  <p><strong>CPF:</strong> {customer.cpf}</p>
                  {customer.endereco?.cidade && <p><strong>Endereço:</strong> {[customer.endereco.rua, customer.endereco.numero, customer.endereco.bairro, customer.endereco.cidade, customer.endereco.estado].filter(Boolean).join(', ')}</p>}
                </div>
                <div className="review-section">
                  <h4><i className="fa-solid fa-box"></i> Itens</h4>
                  {cartItems.map(item => {
                    return (
                      <div key={item.cartKey || item.id} className="review-item">
                        <span className="review-item-name">{(item.displayName || item.nome)} <span className="review-item-qty">({item.qty}x)</span></span>
                        <div className="review-item-right">
                          <span className="review-item-price">{formatPreco(item.preco * item.qty)}</span>
                          <span className="review-item-tag aprazo">A Prazo</span>
                        </div>
                        {item.semDevolucao && <span className="review-item-nodev">SEM DEVOLUÇÃO</span>}
                      </div>
                    )
                  })}
                  {hasSemDevolucao && (
                    <div className="checkout-nodev">
                      <div className="checkout-nodev-warn">
                        <i className="fa-solid fa-triangle-exclamation"></i>
                        <strong>Alguns itens são SEM DEVOLUÇÃO</strong>
                        <span>Produtos marcados com "Sem Devolução" não possuem troca nem reembolso após a compra.</span>
                      </div>
                      <label className="checkout-nodev-confirm">
                        <input type="checkbox" checked={confirmaSemDevolucao} onChange={e => setConfirmaSemDevolucao(e.target.checked)} />
                        <span>Estou ciente e aceito que esses produtos não têm devolução.</span>
                      </label>
                    </div>
                  )}
                </div>
                <div className="review-section">
                  <h4><i className="fa-solid fa-credit-card"></i> Pagamento</h4>
                  <p className="review-payment">
                    {pagamento === 'avista' && '💵 Pagamento à vista'}
                    {pagamento === 'aprazo' && '📋 Pagamento a prazo'}
                    {pagamento === 'misto' && '💵 Misto (parte à vista, parte a prazo)'}
                  </p>
                </div>
                <div className="review-total">
                  <span>Total Geral</span>
                  <span className="review-total-price">{formatPreco(cartTotal)}</span>
                </div>
                <div className="checkout-nav">
                  <button className="btn-back" disabled={checkoutSubmitting} onClick={() => setCheckout('payment')}><i className="fa-solid fa-arrow-left"></i> Voltar</button>
                  <button className="btn-next" onClick={finalizarCheckout} disabled={checkoutSubmitting || (hasSemDevolucao && !confirmaSemDevolucao)}>
                    {checkoutSubmitting ? (
                      <><i className="fa-solid fa-spinner fa-spin"></i> Finalizando Pedido...</>
                    ) : (
                      <><i className="fa-solid fa-check"></i> Finalizar Pedido</>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ADMIN LOGIN MODAL */}
      {showAdminLogin && (
        <div className="overlay">
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '380px' }}>
            <button className="modal-close" onClick={() => setShowAdminLogin(false)}><i className="fa-solid fa-xmark"></i></button>
            <div className="modal-body" style={{ textAlign: 'center' }}>
              <div style={{ width: 48, height: 48, borderRadius: '50%', background: '#fef3c7', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 0.75rem' }}>
                <i className="fa-solid fa-crown" style={{ color: '#f59e0b', fontSize: '1.3rem' }}></i>
              </div>
              <h2 style={{ fontSize: '1.1rem', marginBottom: '0.25rem' }}>Acesso Administrativo</h2>
              <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '1.25rem' }}>Informe suas credenciais</p>
              <div className="form-group" style={{ textAlign: 'left' }}>
                <label>Usuário</label>
                <input type="text" placeholder="thsmadmin" value={adminUser} onChange={e => setAdminUser(e.target.value)} />
              </div>
              <div className="form-group" style={{ textAlign: 'left' }}>
                <label>Senha</label>
                <input type="password" placeholder="••••••••" value={adminPass} onChange={e => setAdminPass(e.target.value)} onKeyDown={e => e.key === 'Enter' && loginAdmin()} />
              </div>
              <button className="btn-next" style={{ width: '100%', marginTop: '0.5rem' }} disabled={!adminUser || !adminPass} onClick={loginAdmin}>
                <i className="fa-solid fa-lock-open"></i> Entrar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* LOGIN MODAL */}
      {showLogin && (
        <div className="overlay">
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '400px' }}>
            <button className="modal-close" onClick={() => setShowLogin(false)}><i className="fa-solid fa-xmark"></i></button>
            <div className="modal-body">
              <h2 style={{ textAlign: 'center', marginBottom: '0.25rem' }}>
                <i className="fa-solid fa-user-circle" style={{ color: 'var(--accent)' }}></i>
              </h2>
              <h2 style={{ textAlign: 'center', fontSize: '1.2rem' }}>{isRegistering ? 'Criar Conta' : 'Entrar'}</h2>
              <p style={{ textAlign: 'center', fontSize: '0.82rem', color: 'var(--text-muted)', marginBottom: '1.25rem' }}>
                {isRegistering ? 'Crie sua conta com telefone e senha.' : 'Entre com seu telefone e senha.'}
              </p>
              <div className="form-group">
                <label>Telefone / Email</label>
                <input type="text" inputMode="email" placeholder="(31) 99999-9999 ou email" value={loginEmail} onChange={e => setLoginEmail(e.target.value)} />
              </div>
              {isRegistering && (
                <div className="form-group">
                  <label>Nome completo *</label>
                  <input type="text" placeholder="Seu nome completo" value={loginNome} onChange={e => setLoginNome(e.target.value)} />
                </div>
              )}
              <div className="form-group">
                <label>Senha</label>
                <input type="password" placeholder="Sua senha" value={loginSenha} onChange={e => setLoginSenha(e.target.value)} />
              </div>
              {!isRegistering && (
                <p style={{ textAlign: 'right', marginBottom: '0.5rem' }}>
                  <button onClick={() => { setShowLogin(false); setShowForgotPassword(true) }} style={{ background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer', fontSize: '0.78rem' }}>
                    <i className="fa-solid fa-question-circle"></i> Esqueci minha senha
                  </button>
                </p>
              )}
              {isRegistering && (
                <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '0.75rem' }}>
                  <i className="fa-solid fa-info-circle"></i> Escolha uma senha para sua conta
                </p>
              )}
              <button className="btn-next" style={{ width: '100%', marginTop: '0.5rem' }} disabled={!loginEmail || !loginSenha || (isRegistering && !loginNome.trim())} onClick={isRegistering ? fazerRegistro : fazerLogin}>
                {isRegistering ? 'Criar Conta' : 'Entrar'}
              </button>
              <p style={{ textAlign: 'center', marginTop: '0.85rem', fontSize: '0.82rem' }}>
                {isRegistering ? 'Já tem conta?' : 'Não tem conta?'}{' '}
                <button onClick={() => setIsRegistering(!isRegistering)} style={{ background: 'none', border: 'none', color: 'var(--accent)', fontWeight: 600, cursor: 'pointer', fontSize: '0.82rem' }}>
                  {isRegistering ? 'Faça login' : 'Cadastre-se'}
                </button>
              </p>
            </div>
          </div>
        </div>
      )}

      {/* FORGOT PASSWORD MODAL */}
      {showForgotPassword && (
        <div className="overlay">
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '400px' }}>
            <button className="modal-close" onClick={() => setShowForgotPassword(false)}><i className="fa-solid fa-xmark"></i></button>
            <div className="modal-body" style={{ textAlign: 'center' }}>
              <div style={{ width: 48, height: 48, borderRadius: '50%', background: '#fef3c7', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 0.75rem' }}>
                <i className="fa-solid fa-key" style={{ color: '#f59e0b', fontSize: '1.3rem' }}></i>
              </div>
              <h2 style={{ fontSize: '1.1rem', marginBottom: '0.25rem' }}>Recuperar Senha</h2>
              <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginBottom: '1.25rem' }}>
                Informe seu telefone para receber um link de recuperação via WhatsApp.
              </p>
              <div className="form-group" style={{ textAlign: 'left' }}>
                <label>Telefone</label>
                <input type="text" placeholder="(31) 99999-9999" value={forgotPhone} onChange={e => setForgotPhone(e.target.value)} />
              </div>
              <button className="btn-next" style={{ width: '100%', marginTop: '0.5rem' }} disabled={!forgotPhone} onClick={requestPasswordRecover}>
                <i className="fa-solid fa-paper-plane"></i> Enviar Link
              </button>
              <p style={{ textAlign: 'center', marginTop: '0.85rem' }}>
                <button onClick={() => { setShowForgotPassword(false); setShowLogin(true) }} style={{ background: 'none', border: 'none', color: 'var(--accent)', fontWeight: 600, cursor: 'pointer', fontSize: '0.82rem' }}>
                  Voltar para login
                </button>
              </p>
            </div>
          </div>
        </div>
      )}

      {/* RECOVER PASSWORD OVERLAY */}
      {showRecoverPassword && (
        <div className="overlay">
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '400px' }}>
            <button className="modal-close" onClick={() => { setShowRecoverPassword(false); setRecoverTelefone(''); setRecoverNewPassword('') }}><i className="fa-solid fa-xmark"></i></button>
            <div className="modal-body" style={{ textAlign: 'center' }}>
              <div style={{ width: 48, height: 48, borderRadius: '50%', background: '#dbeafe', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 0.75rem' }}>
                <i className="fa-solid fa-lock-open" style={{ color: '#2563eb', fontSize: '1.3rem' }}></i>
              </div>
              <h2 style={{ fontSize: '1.1rem', marginBottom: '0.25rem' }}>Redefinir Senha</h2>
              <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginBottom: '1.25rem' }}>
                Escolha uma nova senha para sua conta.
              </p>
              <div className="form-group" style={{ textAlign: 'left' }}>
                <label>Nova Senha</label>
                <input type="password" placeholder="Mínimo 3 caracteres" value={recoverNewPassword} onChange={e => setRecoverNewPassword(e.target.value)} />
              </div>
              <button className="btn-next" style={{ width: '100%', marginTop: '0.5rem' }} disabled={!recoverNewPassword || recoverNewPassword.length < 3} onClick={saveNewPassword}>
                <i className="fa-solid fa-check"></i> Salvar Nova Senha
              </button>
            </div>
          </div>
        </div>
      )}

      {/* NOME OBRIGATÓRIO MODAL */}
      {showNomeObrigatorio && currentUser && (
        <div className="overlay">
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '420px' }}>
            <div className="modal-body">
              <div style={{ textAlign: 'center', marginBottom: '1rem' }}>
                <div style={{ width: 56, height: 56, borderRadius: '50%', background: 'var(--warning-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 0.75rem' }}>
                  <i className="fa-solid fa-user-pen" style={{ fontSize: '1.4rem', color: 'var(--warning)' }}></i>
                </div>
                <h2 style={{ fontSize: '1.1rem', marginBottom: '0.25rem' }}>Atualize seu nome</h2>
                <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>Para continuar, informe seu nome completo.</p>
              </div>
              <div className="form-group" style={{ textAlign: 'left' }}>
                <label>Nome completo *</label>
                <input type="text" autoFocus placeholder="Seu nome completo" value={nomeObrigatorioValue} onChange={e => setNomeObrigatorioValue(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && nomeObrigatorioValue.trim().length >= 2 && !/^usu?[áa]rios?$/i.test(nomeObrigatorioValue.trim())) salvarNomeObrigatorio() }} />
              </div>
              <div style={{ display: 'flex', gap: '0.5rem', marginTop: '1.25rem' }}>
                <button className="btn-next" style={{ flex: 1, justifyContent: 'center' }}
                  disabled={savingNome || nomeObrigatorioValue.trim().length < 2 || /^usu?[áa]rios?$/i.test(nomeObrigatorioValue.trim())}
                  onClick={salvarNomeObrigatorio}>
                  {savingNome ? <><i className="fa-solid fa-spinner fa-spin"></i> Salvando...</> : <><i className="fa-solid fa-check"></i> Salvar Nome</>}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ADDRESS REQUIRED MODAL */}
      {showAddressRequired && (
        <div className="overlay">
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '500px' }}>
            <div className="modal-body">
              <div style={{ textAlign: 'center', marginBottom: '1rem' }}>
                <div style={{ width: 56, height: 56, borderRadius: '50%', background: 'var(--warning-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 0.75rem' }}>
                  <i className="fa-solid fa-location-dot" style={{ fontSize: '1.4rem', color: 'var(--warning)' }}></i>
                </div>
                <h2 style={{ fontSize: '1.1rem', marginBottom: '0.25rem' }}>Endereço Obrigatório</h2>
                <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>Para continuar, cadastre seu endereço de entrega.</p>
              </div>
              <AddressForm value={addressRequiredEndereco} onChange={(addr) => { setAddressRequiredEndereco(addr); setTriedSaveRequired(false) }} showErrors={triedSaveRequired} />
              <div style={{ display: 'flex', gap: '0.5rem', marginTop: '1.25rem' }}>
                <button className="btn-next" style={{ flex: 1, justifyContent: 'center' }} disabled={savingAddress} onClick={() => { setTriedSaveRequired(true); if (addressRequiredEndereco.cep && addressRequiredEndereco.cep.replace(/\D/g, '').length === 8 && addressRequiredEndereco.cidade && addressRequiredEndereco.rua && addressRequiredEndereco.numero) saveRequiredAddress() }}>
                  {savingAddress ? <><i className="fa-solid fa-spinner fa-spin"></i> Salvando...</> : <><i className="fa-solid fa-check"></i> Salvar e Continuar</>}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ADDRESS EDIT MODAL */}
      {showAddressEdit && (
        <div className="overlay">
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '500px' }}>
            <button className="modal-close" onClick={() => setShowAddressEdit(false)}><i className="fa-solid fa-xmark"></i></button>
            <div className="modal-body">
              <div style={{ textAlign: 'center', marginBottom: '1rem' }}>
                <div style={{ width: 56, height: 56, borderRadius: '50%', background: 'var(--warning-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 0.75rem' }}>
                  <i className="fa-solid fa-location-dot" style={{ fontSize: '1.4rem', color: 'var(--warning)' }}></i>
                </div>
                <h2 style={{ fontSize: '1.1rem', marginBottom: '0.25rem' }}>Alterar Endereço</h2>
              </div>
              <AddressForm value={addressEditEndereco} onChange={(addr) => { setAddressEditEndereco(addr); setTriedSaveEdit(false) }} showErrors={triedSaveEdit} />
              <div style={{ display: 'flex', gap: '0.5rem', marginTop: '1.25rem' }}>
                <button className="btn-next" style={{ flex: 1, justifyContent: 'center' }} disabled={savingAddress} onClick={() => { setTriedSaveEdit(true); if (addressEditEndereco.cep && addressEditEndereco.cep.replace(/\D/g, '').length === 8 && addressEditEndereco.cidade && addressEditEndereco.rua && addressEditEndereco.numero) saveAddressEdit() }}>
                  {savingAddress ? <><i className="fa-solid fa-spinner fa-spin"></i> Salvando...</> : <><i className="fa-solid fa-check"></i> Salvar</>}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Mobile user bottom nav (always on when logged in) */}
      {currentUser && (
        <div className="mobile-user-nav">
          <button className="mobile-user-item" onClick={() => navigate('/minha-conta')}>
            <i className="fa-solid fa-clipboard-list"></i>
            <span>Pedidos</span>
          </button>
          <button className="mobile-user-item" onClick={() => navigate('/minha-conta')}>
            <i className="fa-solid fa-coins"></i>
            <span>Financeiro</span>
          </button>
          <button className="mobile-user-item" onClick={logout}>
            <i className="fa-solid fa-right-from-bracket"></i>
            <span>Sair</span>
          </button>
        </div>
      )}

      {/* Mobile cart sticky footer (above user nav when both visible) */}
      {cartCount > 0 && (
        <div className="mobile-cart-bar">
          <div className="mobile-cart-info">
            <span className="mobile-cart-count"><i className="fa-solid fa-bag-shopping"></i> {cartCount} {cartCount === 1 ? 'item' : 'itens'}</span>
            <span className="mobile-cart-total">{formatPreco(cartTotal)}</span>
          </div>
          <button className="mobile-cart-btn" onClick={() => setCartOpen(true)}>
            Ver Carrinho <i className="fa-solid fa-arrow-right"></i>
          </button>
        </div>
      )}
    </div>
  )
}

export default App
