import Map from './components/Map'
import './App.css'

const BRAND = 'bey-visualiser'

function App() {
  const base = import.meta.env.BASE_URL
  return (
    <div className="app">
      <header className="app__header">
        <img className="app__logo" src={`${base}favicon.svg`} alt="" />
        <div className="app__titles">
          <span className="app__name">{BRAND}</span>
          <span className="app__tagline">polling × geography</span>
        </div>
      </header>
      <main className="app__map">
        <Map />
      </main>
    </div>
  )
}

export default App
