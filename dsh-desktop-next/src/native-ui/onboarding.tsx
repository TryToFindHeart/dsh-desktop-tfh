/** SystemYuan first-run flow: a welcome page and one fixed capability page, then the model gate. */
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { ArrowLeft, ArrowRight, Check, LoaderCircle } from 'lucide-react'
import { Button } from '../../../dsh-plugin-desktop/src/native-ui/components/ui/button.tsx'
import { Alert, AlertDescription } from '../../../dsh-plugin-desktop/src/native-ui/components/ui/alert.tsx'
import { DesktopFrame } from '../../../dsh-plugin-desktop/src/native-ui/shared/DesktopFrame.tsx'
import type { DesktopBridge, DesktopState } from '../desktop-contract.ts'
import { OFFLINE_PLUGIN_PAGES } from '../offline-plugins.ts'
import { DEFAULT_FEATURES } from '../profile-features.ts'
import './onboarding.css'
import emblemArtwork from '../../build/app-icon.icon/Assets/systemyuan.svg'

const STEPS = 2
const LAST_PAGE = STEPS - 1

export function Onboarding({ state, locale, bridge }: { state: Pick<DesktopState, 'selected'>; locale: 'zh' | 'en'; bridge: Pick<DesktopBridge, 'command'> }) {
  const t = (zh: string, en: string) => locale === 'zh' ? zh : en
  const platform = document.documentElement.dataset.platform ?? new URLSearchParams(location.search).get('platform') ?? undefined
  const material = platform === 'darwin' ? (document.documentElement.dataset.material === 'off' ? 'off' : 'transparent') : 'off'
  const [page, setPage] = useState(0)
  const [direction, setDirection] = useState(1)
  const [transitioning, setTransitioning] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const slide = useRef<HTMLDivElement>(null)
  const navigationLock = useRef(false)
  const saving = useRef(false)
  const mounted = useRef(true)
  const animation = useRef<Animation | undefined>(undefined)
  const disabled = busy || transitioning
  const steps = [t('欢迎', 'Welcome'), t('随装随用的能力', 'Ready-to-use capabilities')]
  const titles = [t('欢迎使用\n系统院智能体', 'Welcome to\nSystemYuan'), t('能力已就绪，\n直接开始。', 'Everything is ready.\nJust start.')]
  const descriptions = [
    t(`为 Profile「${state.selected}」准备好常用能力。\n设置模型后即可开始使用。`, `Your essentials are set up for Profile “${state.selected}”.\nConnect a model and you are ready to go.`),
    t(OFFLINE_PLUGIN_PAGES[0]!.description.zh, OFFLINE_PLUGIN_PAGES[0]!.description.en),
  ]

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; animation.current?.cancel() } }, [])
  useEffect(() => {
    if (page > 0 || direction < 0) slide.current?.querySelector('h1')?.focus({ preventScroll: true })
    slide.current?.closest('main')?.scrollTo({ top: 0 })
  }, [page, direction])

  async function navigate(next: number) {
    if (navigationLock.current || saving.current || next < 0 || next > LAST_PAGE) return
    navigationLock.current = true
    setTransitioning(true)
    const nextDirection = next > page ? 1 : -1
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches && slide.current) {
      const current = getComputedStyle(slide.current)
      animation.current = slide.current.animate([
        { opacity: current.opacity, transform: current.transform },
        { opacity: 0, transform: `translateX(${-nextDirection * 18}px)` },
      ], { duration: 180, easing: 'cubic-bezier(.4, 0, 1, 1)', fill: 'forwards' })
      await animation.current.finished.catch(() => {})
    }
    if (!mounted.current) return
    setDirection(nextDirection); setPage(next); setTransitioning(false)
    navigationLock.current = false
  }

  /**
   * Both the last step and Skip land on the same place: all capabilities are already
   * enabled by default and the account/model gate is armed, so the user always passes
   * through the model setup after this page.
   */
  async function finish() {
    if (saving.current || navigationLock.current) return
    saving.current = true
    setBusy(true); setFailure('')
    try {
      await bridge.command({
        type: 'onboarding-complete', profile: state.selected,
        browserAccess: false, networkExposure: 'loopback', computerUse: true,
        features: { ...DEFAULT_FEATURES },
      })
    } catch (error) {
      if (!mounted.current) return
      setFailure(error instanceof Error ? error.message : String(error))
      setBusy(false); saving.current = false
    }
  }

  return <><DesktopFrame /><div className="next-onboarding dshNativeContent" lang={locale} data-platform={platform} data-material={material}>
    <header className="next-onboarding-progress">
      <ol aria-label={t('引导进度', 'Setup progress')}>{steps.map((step, index) => <li key={step} aria-current={index === page ? 'step' : undefined}><span className="sr-only">{step}</span></li>)}</ol>
      <span>{page + 1} / {STEPS}</span>
    </header>
    <main className="next-onboarding-main" aria-busy={busy}>
      <div key={page} ref={slide} className="next-onboarding-slide" data-page={page} style={{ '--entry-x': `${direction * 22}px` } as CSSProperties}>
        <section className="next-onboarding-copy" aria-labelledby="onboarding-title">
          {page > 0 && <p className="next-onboarding-eyebrow">{steps[page]}</p>}
          <h1 id="onboarding-title" tabIndex={-1}>{titles[page]!.split('\n').map((line, i) => <span className="next-onboarding-reveal" key={i} style={{ animationDelay: `${80 + i * 130}ms` }}>{line}</span>)}</h1>
          <p className="next-onboarding-description next-onboarding-reveal">{descriptions[page]}</p>
        </section>
        <aside className="next-onboarding-panel next-onboarding-reveal" aria-label={steps[page]}>
          {page === 0 ? <div className="next-onboarding-wordmark" aria-hidden="true">
            <span className="next-onboarding-whale" style={{ maskImage: `url("${emblemArtwork}")` }} />
          </div> : <div className="next-onboarding-plugins" aria-label={t('已启用的能力', 'Enabled capabilities')}>
            {OFFLINE_PLUGIN_PAGES[0]!.plugins.map(plugin => <div className="next-onboarding-plugin" data-enabled="true" key={plugin.name}>
              <span className="next-onboarding-choice-copy">
                <strong>{t(plugin.title.zh, plugin.title.en)}</strong>
                <span>{t(plugin.description.zh, plugin.description.en)}</span>
              </span>
            </div>)}
          </div>}
        </aside>
        <div className="next-onboarding-actions">
          <Button className="next-onboarding-next" size="lg" disabled={disabled} onClick={() => void (page === LAST_PAGE ? finish() : navigate(page + 1))}>
            {busy ? <><LoaderCircle className="animate-spin" />{t('正在进入…', 'Opening…')}</> : page === LAST_PAGE ? <>{t('完成并开始', 'Finish and start')}<Check /></> : <>{t('下一步', 'Continue')}<ArrowRight /></>}
          </Button>
        </div>
      </div>
      {failure && <Alert variant="destructive" className="next-onboarding-error"><AlertDescription>{failure}</AlertDescription></Alert>}
    </main>
    <nav className="next-onboarding-nav" aria-label={t('引导导航', 'Setup navigation')}>
      <footer className="next-onboarding-nav-bar">
        {page > 0 ? <Button variant="ghost" disabled={disabled} onClick={() => void navigate(page - 1)}><ArrowLeft />{t('上一步', 'Back')}</Button> : <span />}
        <Button variant="ghost" disabled={disabled} onClick={() => void finish()}>{t('跳过', 'Skip')}</Button>
      </footer>
    </nav>
  </div></>
}
