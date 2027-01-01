import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Compartment, EditorState } from '@codemirror/state'
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { bracketMatching, indentOnInput } from '@codemirror/language'
import { javascript } from '@codemirror/lang-javascript'
import { acceptedCount, appliedPrediction, cycle, dismiss, dismissedPrediction, ghostDiffExtension, ghostState, predictionBaseline, reseededPrediction, setGhosts, tabAction, type GhostState } from './editor/ghostDiffExtension'
import { editorTheme } from './editor/editorTheme'
import { EditHistory, type Edit } from './engine/editHistory'
import { DeterministicASTProvider, modelEndpoint, type ModelSettings } from './engine/llmBackend'
import { PredictionRequests } from './engine/predictionRequests'
import type { PredictedHunk, Prediction } from './engine/predictor'
import { scenarios, simulateFirstEdit, type Scenario } from './scenarios'

const ast = new DeterministicASTProvider()
const empty: GhostState = { hunks: [], active: 0 }
const initialModel: ModelSettings = { baseUrl: '', model: '', apiKey: '' }
const ms = (value: number) => `${value.toFixed(1)} ms`
const scenarioNumber = (number: number) => String(number + 1).padStart(2, '0')

function Icon({ name, size = 16 }: { name: string; size?: number }) {
  const shapes: Record<string, ReactNode> = {
    bolt: <path d="M13 2 4 14h7l-1 8 10-12h-7l1-8Z" />,
    play: <path d="m8 5 12 7-12 7V5Z" />,
    reset: <><path d="M3 12a9 9 0 1 1 2.7 6.4M3 12V5m0 7h7" /></>,
    settings: <><circle cx="12" cy="12" r="3" /><path d="m10 3-.7 2.4-2 .9-2.2-1.1L3 8.9l1.8 1.7v2.8L3 15.1l2.1 3.7 2.2-1.1 2 .9L10 21h4l.7-2.4 2-.9 2.2 1.1 2.1-3.7-1.8-1.7v-2.8L21 8.9l-2.1-3.7-2.2 1.1-2-.9L14 3z" /></>,
    code: <><path d="m8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18" /></>,
    spark: <><path d="M12 2c1.4 6 3.9 8.6 10 10-6.1 1.4-8.6 4-10 10C10.6 16 8 13.4 2 12 8 10.6 10.6 8 12 2Z" /></>,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    speed: <><path d="M4.5 18a9 9 0 1 1 15 0H4.5ZM12 14l4-5" /><circle cx="12" cy="14" r="1" /></>,
    arrow: <path d="M4 12h15m-6-6 6 6-6 6" />,
    close: <path d="m6 6 12 12m0-12L6 18" />,
  }
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{shapes[name]}</svg>
}

function ModelDialog({ settings, close, save }: { settings: ModelSettings; close: () => void; save: (settings: ModelSettings) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [error, setError] = useState('')
  useLayoutEffect(() => { dialog.current?.showModal() }, [])
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const next = { baseUrl: String(fields.get('baseUrl')).trim(), model: String(fields.get('model')).trim(), apiKey: String(fields.get('apiKey')).trim() }
    try {
      modelEndpoint(next.baseUrl)
      if (!next.model) throw new Error('Enter a model name.')
      save(next)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Invalid settings.')
    }
  }
  return <dialog ref={dialog} onCancel={(event) => { event.preventDefault(); close() }} aria-labelledby="model-heading">
    <div className="dialog-heading"><h2 id="model-heading">Model connection</h2><button type="button" className="icon-btn" aria-label="Close model settings" onClick={close}><Icon name="close" /></button></div>
    <p>Optional. LLM mode sends the file and recent edit summaries to your endpoint. It must allow browser requests (CORS). Your key stays in this tab until you reload.</p>
    <form onSubmit={submit}>
      <label>API base URL<input name="baseUrl" type="url" placeholder="https://api.example.com/v1" defaultValue={settings.baseUrl} required /></label>
      <label>Model<input name="model" placeholder="Model ID" defaultValue={settings.model} required /></label>
      <label>API key <span>optional</span><input name="apiKey" type="password" autoComplete="off" defaultValue={settings.apiKey} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" onClick={close}>Cancel</button><button className="primary" type="submit">Save & enable LLM</button></div>
    </form>
  </dialog>
}

function Panel({ icon, title, meta, children }: { icon: string; title: string; meta?: string; children: ReactNode }) {
  return <section className="panel-section">
    <div className="panel-title"><Icon name={icon} /><h3>{title}</h3>{meta && <span>{meta}</span>}</div>
    {children}
  </section>
}

function Workspace({ scenario, index, mode, settings, setDirty }: { scenario: Scenario; index: number; mode: 'AST' | 'LLM'; settings: ModelSettings; setDirty: (dirty: boolean) => void }) {
  const mount = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const config = useRef({ mode, settings })
  const refreshEngine = useRef<() => void>(null)
  const [ghosts, setState] = useState<GhostState>(empty)
  const [edits, setEdits] = useState<readonly Edit[]>([])
  const [stats, setStats] = useState<Prediction>()
  const [paintMs, setPaintMs] = useState<number>()
  const [clean, setClean] = useState(true)
  const [applied, setApplied] = useState(0)
  const [modelStatus, setModelStatus] = useState('AST ready')
  useLayoutEffect(() => {
    const historyLog = new EditHistory()
    const requests = new PredictionRequests()
    const lineWrapping = new Compartment()
    const narrowScreen = window.matchMedia('(max-width: 480px)')
    let dismissed: PredictedHunk[] = []
    let frame = 0
    let active = true
    let version = 0

    function recompute(code: string, revision: number, started: number, accepted?: { last: boolean }) {
      if (!active || revision !== version) return
      const context = { anchor: editor.state.field(predictionBaseline), code, history: historyLog.recent() }
      const result = ast.predict(context)
      function render(prediction: Prediction, status: string) {
        const hunks = prediction.hunks.filter((hunk) => !dismissed.some((item) =>
          item.from === hunk.from && item.to === hunk.to && item.insert === hunk.insert && item.remove === hunk.remove))
        const caret = editor.state.selection.main.head
        const retained = accepted ? hunks.findIndex((hunk) => hunk.from === caret) : -1
        editor.dispatch({ effects: setGhosts.of({ hunks, active: Math.max(retained, 0) }) })
        setStats(prediction)
        setModelStatus(status)
        cancelAnimationFrame(frame)
        if (hunks.length) {
          frame = requestAnimationFrame(() => { if (active && revision === version) setPaintMs(performance.now() - started) })
        } else setPaintMs(undefined)
      }
      const model = !accepted && config.current.mode === 'LLM' ? config.current.settings : undefined
      void requests.refresh(context, result, model, render, setModelStatus)
    }

    const editor = new EditorView({
      parent: mount.current!,
      state: EditorState.create({
        doc: scenario.code,
        extensions: [
          lineNumbers(), highlightActiveLineGutter(), highlightActiveLine(), drawSelection(), history(),
          indentOnInput(), bracketMatching(), javascript({ typescript: true }),
          keymap.of([...defaultKeymap, ...historyKeymap]), ghostDiffExtension, editorTheme,
          lineWrapping.of(narrowScreen.matches ? EditorView.lineWrapping : []),
          EditorView.contentAttributes.of({ 'aria-label': `TypeScript editor for ${scenario.title}`, spellcheck: 'false' }),
          EditorView.updateListener.of((update) => {
            const field = update.state.field(ghostState)
            if (field !== update.startState.field(ghostState)) setState(field)
            const skipped = update.transactions.map((tr) => tr.annotation(dismissedPrediction)).find(Boolean)
            if (skipped) {
              dismissed.push(skipped)
              version++
              requests.cancel()
              setModelStatus('Prediction dismissed')
              if (!field.hunks.length) setPaintMs(undefined)
            }
            if (!update.docChanged) return
            const started = performance.now()
            const revision = ++version
            requests.cancel()
            cancelAnimationFrame(frame)
            const code = update.state.doc.toString()
            const accepted = update.transactions.map((tr) => tr.annotation(appliedPrediction)).find(Boolean)
            const indentation = update.transactions.some((tr) => tr.isUserEvent('input.indent') || tr.isUserEvent('delete.dedent'))
            const allDismissed = indentation && dismissed.length > 0 && !update.startState.field(ghostState).hunks.length
            if (accepted || indentation) {
              dismissed = dismissed.map((hunk) => ({ ...hunk, from: update.changes.mapPos(hunk.from, 1), to: update.changes.mapPos(hunk.to, -1) }))
            } else dismissed = []
            const action = update.transactions.some((tr) => tr.isUserEvent('undo')) ? 'undo'
              : update.transactions.some((tr) => tr.isUserEvent('redo')) ? 'redo' : undefined
            historyLog.record(update.startState.doc.toString(), code, Boolean(accepted), action)
            setEdits(historyLog.recent())
            setClean(code === scenario.code)
            setDirty(code !== scenario.code)
            setApplied(update.state.field(acceptedCount))
            if (!field.hunks.length) setPaintMs(undefined)
            if (update.transactions.some((tr) => tr.annotation(reseededPrediction))) {
              setStats(undefined)
              setModelStatus('AST ready')
              return
            }
            if (allDismissed) return
            if (accepted && !accepted.last && field.hunks[0]?.rule === 'model') return
            queueMicrotask(() => recompute(code, revision, started, accepted))
          }),
        ],
      }),
    })
    function updateLineWrapping(event: MediaQueryListEvent) {
      editor.dispatch({ effects: lineWrapping.reconfigure(event.matches ? EditorView.lineWrapping : []) })
    }
    narrowScreen.addEventListener('change', updateLineWrapping)
    view.current = editor
    refreshEngine.current = () => {
      dismissed = []
      cancelAnimationFrame(frame)
      setPaintMs(undefined)
      recompute(editor.state.doc.toString(), ++version, performance.now())
    }
    return () => {
      active = false
      narrowScreen.removeEventListener('change', updateLineWrapping)
      requests.cancel()
      cancelAnimationFrame(frame)
      editor.destroy()
      view.current = null
      refreshEngine.current = null
    }
  }, [scenario, setDirty])

  useLayoutEffect(() => {
    if (config.current.mode === mode && config.current.settings === settings) return
    config.current = { mode, settings }
    refreshEngine.current?.()
  }, [mode, settings])

  function tryFirst() {
    const editor = view.current
    if (!editor || editor.state.doc.toString() !== scenario.code) return
    const change = simulateFirstEdit(scenario)
    editor.dispatch({ changes: change, selection: { anchor: change.from + change.insert.length }, userEvent: 'input' })
    editor.focus()
  }

  const current = ghosts.hunks[ghosts.active]
  return <>
    <section className="brief">
      <div><div className="eyebrow"><span className="indicator" /> SCENARIO {scenarioNumber(index)} <span className="eyebrow-divider" /> <span className="badge">{scenario.badge}</span></div>
        <h1>{scenario.title}</h1><p>{scenario.instruction}</p></div>
      <div className="brief-actions">
        <div className="latency-chip" title="Latest edit to scheduled ghost-diff frame"><span>KEYSTROKE → GHOST-DIFF</span><strong>{paintMs === undefined ? '— ms' : ms(paintMs)}</strong></div>
        <button className="primary" disabled={!clean} onClick={tryFirst}><Icon name="play" size={14} /> Try first edit</button>
      </div>
    </section>
    <div className="workspace">
      <section className="editor-card" aria-label="Editor workspace">
        <header className="filebar"><span><Icon name="code" />{scenario.file}</span><span className="filetype">TypeScript</span></header>
        <div className="editor-mount" ref={mount} />
        <div className={current ? 'hud hud-active' : 'hud'}>
          <div className="hud-summary" aria-live="polite">
            <span className="hud-icon"><Icon name="spark" size={15} /></span>
            <div><strong>{current ? current.reason : applied ? 'Edits applied' : clean ? 'Ready for your first edit' : 'No follow-up edits'}</strong>
              <small>{current ? `Hunk ${ghosts.active + 1} / ${ghosts.hunks.length} · Line ${current.line}${applied ? ` · ${applied} accepted` : ''}` : applied ? `${applied} accepted in this scenario` : clean ? 'Related changes will appear inline.' : 'Make another edit to check for suggestions.'}</small></div>
          </div>
          <div className="hud-keys">
            <button disabled={!current} onClick={() => view.current && tabAction(view.current)}><kbd>Tab</kbd> Jump / apply</button>
            <button disabled={!current} onClick={() => view.current && cycle(view.current)}><kbd>Shift+Tab</kbd> Next</button>
            <button disabled={!current} onClick={() => view.current && dismiss(view.current)}><kbd>Esc</kbd> Dismiss hunk</button>
          </div>
        </div>
        <footer className="editor-status"><span><span className="indicator" /> {modelStatus}</span><span>{stats?.syntaxIssues ? `${stats.syntaxIssues} syntax issue(s)` : 'UTF-8 · TypeScript'}</span></footer>
      </section>
      <aside className="inspector" aria-label="Prediction inspector">
        <Panel icon="spark" title="Predicted hunks" meta={String(ghosts.hunks.length).padStart(2, '0')}>
          {!current ? <div className="panel-empty">No predictions yet.</div> : <div className="hunk-list">{ghosts.hunks.map((hunk, i) =>
            <button key={hunk.id} className={i === ghosts.active ? 'hunk selected' : 'hunk'} onClick={() => view.current && tabAction(view.current, i)}>
              <span><b>{hunk.reason}</b><small>L{hunk.line} <span>·</span> {hunk.rule.replaceAll('-', ' ')}</small></span><Icon name="arrow" size={14} />
            </button>)}</div>}
        </Panel>
        <Panel icon="speed" title="Latency breakdown">
          <dl className="metrics"><div><dt>AST parse + syntax</dt><dd>{stats ? ms(stats.parseMs) : '—'}</dd></div><div><dt>Prediction</dt><dd>{stats ? ms(stats.predictMs) : '—'}</dd></div><div><dt>Engine total</dt><dd>{stats ? ms(stats.totalMs) : '—'}</dd></div></dl>
        </Panel>
        <Panel icon="clock" title="Edit history" meta={`${edits.length} / 10`}>
          {!edits.length ? <div className="panel-empty">Your latest edits will appear here.</div> : <ol className="history-list">{[...edits].reverse().map((edit) => <li key={edit.id}><span>{String(edit.id).padStart(2, '0')}</span><b>{edit.summary}</b></li>)}</ol>}
        </Panel>
      </aside>
    </div>
  </>
}

export default function App() {
  const [index, setIndex] = useState(0)
  const [reset, resetWorkspace] = useState(0)
  const [mode, setMode] = useState<'AST' | 'LLM'>('AST')
  const [settings, setSettings] = useState(initialModel)
  const [showSettings, setShowSettings] = useState(false)
  const [dirty, setDirty] = useState(false)
  const scenario = scenarios[index]
  useEffect(() => {
    if (!dirty) return
    function warnBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warnBeforeUnload)
    return () => window.removeEventListener('beforeunload', warnBeforeUnload)
  }, [dirty])

  function discardChanges(action: () => void) {
    if (dirty && !window.confirm('Discard edits in this scenario?')) return
    setDirty(false)
    action()
  }
  return <div className="app">
    <header className="topbar">
      <div className="brand"><span className="brand-icon"><Icon name="bolt" size={19} /></span><span>NextEdit <small>/ prediction lab</small></span></div>
      <div className="top-actions">
        <div className="engine" aria-label="Prediction engine"><span>Engine</span><button aria-pressed={mode === 'AST'} onClick={() => setMode('AST')}>AST</button><button aria-pressed={mode === 'LLM'} onClick={() => settings.baseUrl ? setMode('LLM') : setShowSettings(true)}>LLM</button></div>
        <button className="icon-btn" aria-label="Model settings" title="Model settings" onClick={() => setShowSettings(true)}><Icon name="settings" /></button>
        <button onClick={() => discardChanges(() => resetWorkspace((n) => n + 1))}><Icon name="reset" size={14} /> Reset</button>
      </div>
    </header>
    <main>
      <p className="tagline">A code editor that predicts your next edit. Its TypeScript AST engine runs locally in your browser.</p>
      <nav className="scenarios" aria-label="Coding scenarios">
        {scenarios.map((item, i) => <button key={item.id} aria-current={i === index ? 'true' : undefined} onClick={() => { if (i !== index) discardChanges(() => setIndex(i)) }}><span>{scenarioNumber(i)}</span>{item.title}</button>)}
      </nav>
      <Workspace key={`${scenario.id}:${reset}`} scenario={scenario} index={index} mode={mode} settings={settings} setDirty={setDirty} />
    </main>
    {showSettings && <ModelDialog settings={settings} close={() => setShowSettings(false)} save={(next) => { setSettings(next); setMode('LLM'); setShowSettings(false) }} />}
  </div>
}
