import '@fontsource/ibm-plex-sans/400.css'
import '@fontsource/ibm-plex-sans/500.css'
import '@fontsource/ibm-plex-sans/600.css'
import './style.css'
import './dashboard.css'
import { asset } from './data.js'
import { language, onLanguageChange, setLanguage, t } from './i18n.js'

const pages = Object.fromEntries(['map', 'analytics', 'about'].map(name => [name, document.getElementById(`${name}-page`)]))
const links = document.querySelectorAll('.site-nav a')
const mapFilters = document.getElementById('open-filters')
const mapStartup = document.getElementById('map-startup')
let mapModule
let analytics
let currentPage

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
  const name = t('Serbia Crash Atlas')
  document.title = currentPage && currentPage !== 'map'
    ? `${t(currentPage === 'analytics' ? 'Analytics' : 'About')} · ${name}`
    : name
}

onLanguageChange(() => {
  const code = { 'sr-Latn': 'SR', 'sr-Cyrl': 'СР', en: 'EN' }
  document.getElementById('language-code').textContent = code[language]
  for (const option of options) option.setAttribute('aria-pressed', String(option.dataset.language === language))
  const active = options.find(option => option.dataset.language === language)
  trigger.setAttribute('aria-label', `${t('Language')} · ${active.textContent}`)
  updateTitle()
})
setLanguage(language)

document.getElementById('download-data').href = asset('data/serbia-crash-atlas-gpkg.zip')

async function showPage() {
  const requested = location.hash.slice(1)
  const page = Object.prototype.hasOwnProperty.call(pages, requested) ? requested : 'map'
  currentPage = page
  for (const [name, panel] of Object.entries(pages)) panel.hidden = name !== page
  mapFilters.hidden = page !== 'map'
  for (const link of links) {
    if (link.hash === `#${page}`) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
  updateTitle()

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
  } else {
    mapModule?.then(module => {
      if (pages.map.hidden) module?.closeMapFilters()
    })
    if (page === 'analytics') analytics ??= import('./analytics.js').then(module => module.startAnalytics())
  }
}

window.addEventListener('hashchange', showPage)
showPage()
