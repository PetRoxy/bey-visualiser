import { useEffect, useState } from 'react'
import Map from './components/Map'
import './App.css'

const BRAND = 'bey-visualiser'

type Theme = 'light' | 'dark'

function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem('bey-theme')
    if (saved === 'light' || saved === 'dark') return saved
    return window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light'
  })

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('bey-theme', theme)
  }, [theme])

  return {
    theme,
    toggle: () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')),
  }
}

function App() {
  const base = import.meta.env.BASE_URL
  const { theme, toggle } = useTheme()
  return (
    <div className="app">
      <header className="app__header">
        <img className="app__logo" src={`${base}favicon.svg`} alt="" />
        <div className="app__titles">
          <span className="app__name">{BRAND}</span>
          <span className="app__tagline">polling × geography</span>
        </div>
        <button
          className="app__theme-toggle"
          onClick={toggle}
          aria-label={
            theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'
          }
          title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
        >
          {theme === 'dark' ? '☀' : '☾'}
        </button>
      </header>
      <main className="app__map">
        <Map theme={theme} />
      </main>
    </div>
  )
}

export default App
