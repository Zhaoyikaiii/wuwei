import {SegmentedControl, Switch} from './ui'
import {tr} from './i18n.ts'
import {LanguageSelect} from './Language'
import {palettes, type Palette, type Theme} from './palettes.ts'
import {useView} from './store'

export function Appearance() {
  const {theme, setTheme, palette, setPalette, graph, labels, grid, minimap, setCanvasOption} = useView()

  return (
    <div id="settings-content" className="settings-pane" role="tabpanel" aria-label={tr('外观')}>
      <section className="appearance-group">
        <h3>{tr('明暗模式与语言')}</h3>
        <SegmentedControl<Theme>
          selected={theme}
          onSelect={setTheme}
          aria-label={tr('明暗模式')}
          items={[
            {id: 'system', label: tr('跟随系统')},
            {id: 'light', label: tr('浅色')},
            {id: 'dark', label: tr('深色')},
          ]}
        />
        <LanguageSelect />
      </section>

      <section className="appearance-group">
        <h3>{tr('画布显示')}</h3>
        <Switch placement="end" checked={graph} onChange={e => setCanvasOption('graph', e.target.checked)} label={tr('显示脑图')} />
        <Switch placement="end" checked={labels} onChange={e => setCanvasOption('labels', e.target.checked)} label={tr('显示标题')} />
        <Switch placement="end" checked={grid} onChange={e => setCanvasOption('grid', e.target.checked)} label={tr('背景点阵')} />
        <Switch placement="end" checked={minimap} onChange={e => setCanvasOption('minimap', e.target.checked)} label={tr('导航缩略图')} />
      </section>

      <section className="appearance-group">
        <h3>{tr('配色方案')}</h3>
        <div className="palette-list" role="radiogroup" aria-label={tr('配色方案')}>
          {Object.entries(palettes).map(([id, label]) => (
            <label key={id}>
              <input type="radio" name="palette" checked={id === palette} onChange={() => setPalette(id as Palette)} />
              <span>{label}</span>
              <span className="palette-sample" data-palette={id} aria-hidden="true">
                <i /><i /><i /><i /><i />
              </span>
            </label>
          ))}
        </div>
      </section>
    </div>
  )
}
