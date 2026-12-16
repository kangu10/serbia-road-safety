import '@fontsource/ibm-plex-sans/400.css'
import '@fontsource/ibm-plex-sans/500.css'
import '@fontsource/ibm-plex-sans/600.css'
import './style.css'
import './dashboard.css'
import { asset, loadCatalog } from './data.js'
import { language, onLanguageChange, setLanguage, t } from './i18n.js'

const appShell = document.querySelector('.atlas')
const pageOrder = ['map', 'analytics', 'about']
const pages = Object.fromEntries(pageOrder.map(name => [name, document.getElementById(`${name}-page`)]))
const links = document.querySelectorAll('.site-nav a')
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
const mapFilters = document.getElementById('open-filters')
const mapStartup = document.getElementById('map-startup')
const copyButtons = {
  map: document.getElementById('map-copy-link'),
  analytics: document.getElementById('analytics-copy-link'),
}
const copyStatus = document.getElementById('copy-link-status')
const copyDialog = document.getElementById('copy-link-dialog')
const copyValue = document.getElementById('copy-link-value')
let mapModule
let analytics
let currentPage
let activeSlide
let linkParams
let copiedButton
let copyTimer
let coverage

async function copyViewLink(event) {
  const button = event.currentTarget
  const params = linkParams?.()
  if (!params) return
  const url = new URL(location.href)
  url.search = params.toString()
  url.hash = currentPage
  clearTimeout(copyTimer)
  copiedButton?.removeAttribute('data-copied')
  copyStatus.textContent = ''
  try {
    await navigator.clipboard.writeText(url.href)
    copiedButton = button
    button.setAttribute('data-copied', '')
    copyStatus.textContent = t('Link copied')
    copyTimer = setTimeout(() => button.removeAttribute('data-copied'), 2200)
  } catch {
    copyValue.value = url.href
    copyDialog.showModal()
    copyValue.focus()
    copyValue.select()
  }
}

for (const button of Object.values(copyButtons)) button.onclick = copyViewLink

const picker = document.getElementById('language-picker')
const trigger = document.getElementById('language-trigger')
const choices = document.getElementById('language-options')
const options = [...choices.querySelectorAll('[data-language]')]

function toggleLanguageMenu(open) {
  choices.hidden = !open
  trigger.setAttribute('aria-expanded', String(open))
}

picker.addEventListener('pointerenter', event => {
  if (event.pointerType === 'mouse') toggleLanguageMenu(true)
})
picker.addEventListener('pointerleave', event => {
  if (event.pointerType === 'mouse' && !picker.querySelector(':focus-visible')) toggleLanguageMenu(false)
})
picker.addEventListener('focusout', event => {
  if (!picker.contains(event.relatedTarget) && !picker.matches(':hover')) toggleLanguageMenu(false)
})
trigger.onclick = event => toggleLanguageMenu(event.pointerType === 'mouse' ? true : choices.hidden)
picker.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !choices.hidden) {
    event.stopPropagation()
    toggleLanguageMenu(false)
    trigger.focus()
  }
  if (event.key === 'ArrowDown' && event.target === trigger) {
    event.preventDefault()
    toggleLanguageMenu(true)
    options.find(option => option.dataset.language === language).focus()
  }
})
document.addEventListener('pointerdown', event => {
  if (!picker.contains(event.target)) toggleLanguageMenu(false)
})
for (const option of options) {
  option.onclick = () => {
    toggleLanguageMenu(false)
    trigger.focus()
    setLanguage(option.dataset.language)
  }
}

function updateTitle() {
  const name = t('Road safety in Serbia')
  document.title = currentPage && currentPage !== 'map'
    ? `${t(currentPage === 'analytics' ? 'Analytics' : 'About')} · ${name}`
    : name
}

function updateCoverage() {
  if (!coverage) return
  const first = coverage.firstDate.slice(0, 4)
  const through = coverage.sourceThrough ?? coverage.lastDate
  const last = through.slice(0, 4)
  document.getElementById('coverage-years').textContent = ` · ${first === last ? first : `${first}–${last}`}`
  const label = document.getElementById('coverage-through')
  const locale = language === 'en' ? 'en-GB' : language
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(through))
  label.textContent = t('Records through {date}').replace('{date}', date)
  label.hidden = false
}

onLanguageChange(() => {
  const code = { 'sr-Latn': 'SR', 'sr-Cyrl': 'СР', en: 'EN' }
  document.getElementById('language-code').textContent = code[language]
  for (const option of options) option.setAttribute('aria-pressed', String(option.dataset.language === language))
  const active = options.find(option => option.dataset.language === language)
  trigger.setAttribute('aria-label', `${t('Language')} · ${active.textContent}`)
  updateTitle()
  updateCoverage()
})
setLanguage(language)
loadCatalog().then(catalog => {
  coverage = catalog
  updateCoverage()
}).catch(() => { /* Map and Analytics report catalog load errors. */ })

document.getElementById('download-data').href = asset('data/serbia-crash-atlas-gpkg.zip')

function finishPageSlide() {
  if (!activeSlide) return
  const { outgoingPanel, outgoing, incoming } = activeSlide
  activeSlide = null
  outgoingPanel.hidden = true
  outgoing.cancel()
  incoming.cancel()
}

reducedMotion.addEventListener('change', event => {
  if (event.matches) finishPageSlide()
})

function showPanels(page, previousPage) {
  finishPageSlide()
  const shouldSlide = previousPage && previousPage !== page && !reducedMotion.matches &&
    typeof pages[page].animate === 'function'
  for (const [name, panel] of Object.entries(pages)) {
    panel.hidden = name !== page && !(shouldSlide && name === previousPage)
    panel.inert = name !== page
  }
  if (!shouldSlide) return

  const direction = pageOrder.indexOf(page) > pageOrder.indexOf(previousPage) ? 1 : -1
  const timing = { duration: 280, easing: 'cubic-bezier(.22, .61, .36, 1)' }
  const outgoingPanel = pages[previousPage]
  const outgoing = outgoingPanel.animate([
    { transform: 'translateX(0)' },
    { transform: `translateX(${-direction * 100}%)` },
  ], { ...timing, fill: 'forwards' })
  const incoming = pages[page].animate([
    { transform: `translateX(${direction * 100}%)` },
    { transform: 'translateX(0)' },
  ], timing)
  activeSlide = { outgoingPanel, outgoing, incoming }
  outgoing.onfinish = () => {
    if (activeSlide?.outgoing === outgoing) finishPageSlide()
  }
}

async function showPage() {
  const requested = location.hash.slice(1)
  const page = Object.prototype.hasOwnProperty.call(pages, requested) ? requested : 'map'
  const previousPage = currentPage
  currentPage = page
  linkParams = null
  for (const button of Object.values(copyButtons)) button.disabled = true
  if (copyDialog.open) copyDialog.close()
  showPanels(page, previousPage)
  mapFilters.hidden = page !== 'map'
  for (const link of links) {
    if (link.hash === `#${page}`) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
  updateTitle()
  appShell.hidden = false

  if (page === 'map') {
    if (!mapModule) {
      mapStartup.dataset.i18n = 'Loading map…'
      mapStartup.textContent = t(mapStartup.dataset.i18n)
      mapStartup.hidden = false
      mapModule = import('./main.js').then(async module => {
        await module.startMap()
        mapStartup.hidden = true
        return module
      }).catch(error => {
        mapStartup.dataset.i18n = 'The map could not start. Reload the preview or open it in your browser.'
        mapStartup.textContent = t(mapStartup.dataset.i18n)
        mapModule = null
        console.error(error)
        return null
      })
    }
    const module = await mapModule
    module?.resizeMap()
    if (currentPage === page && module?.mapLinkParams()) {
      linkParams = module.mapLinkParams
      copyButtons.map.disabled = false
    }
  } else {
    mapModule?.then(module => {
      if (currentPage !== 'map') module?.closeMapFilters()
    })
    if (page === 'analytics') {
      analytics ??= import('./analytics.js').then(module => module.startAnalytics())
      const params = await analytics
      if (currentPage === page && params) {
        linkParams = params
        copyButtons.analytics.disabled = false
      }
    }
  }
}

window.addEventListener('hashchange', showPage)
showPage()
