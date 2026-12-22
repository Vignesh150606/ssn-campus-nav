import { useEffect, useRef, useState } from 'react'

/** Asks before an action that is hard to undo. `ask()` resolves to null when cancelled, otherwise to the note text. */
export function useAsk() {
  const [question, setQuestion] = useState(null)
  const dialog = useRef(null)
  const [note, setNote] = useState('')

  useEffect(() => { if (question) dialog.current?.showModal() }, [question])

  const ask = options => new Promise(resolve => { setNote(''); setQuestion({ ...options, resolve }) })
  const finish = answer => { question?.resolve(answer); setQuestion(null) }

  const element = question && (
    <dialog ref={dialog} className="staff-dialog" aria-labelledby="staff-dialog-title"
      onCancel={event => { event.preventDefault(); finish(null) }}>
      <form onSubmit={event => { event.preventDefault(); finish(note.trim()) }}>
        <h2 id="staff-dialog-title">{question.title}</h2>
        {question.body && <p>{question.body}</p>}
        {question.note && (
          <label className="staff-field">
            <span>{question.note}</span>
            <textarea className="staff-input" rows={3} maxLength={1500} required={question.noteRequired}
              value={note} onChange={event => setNote(event.target.value)} />
          </label>
        )}
        <div className="staff-actions">
          <button type="button" className="staff-button" onClick={() => finish(null)}>Cancel</button>
          <button type="submit" className={`staff-button ${question.danger ? 'is-danger' : 'is-primary'}`}>{question.confirm}</button>
        </div>
      </form>
    </dialog>
  )
  return [ask, element]
}

/** One short message at the foot of the screen, visible from any section. */
export function useToast() {
  const [toast, setToast] = useState(null)
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), toast.error ? 8000 : 4000)
    return () => clearTimeout(timer)
  }, [toast])
  const flash = (text, error = false) => setToast({ text, error })
  return [flash, toast && <p className="staff-toast" role={toast.error ? 'alert' : 'status'}>{toast.text}</p>]
}
