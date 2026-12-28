import {Card, CardContent, CardHeader, SegmentedControl, Switch} from './ui'
import {tr} from './i18n.ts'
import {LanguageSelect} from './Language'
import {palettes, type Palette, type Theme} from './palettes.ts'
import {useView} from './store'

export function Appearance() {
  const hint = tr('外观更改立即生效，自动保存在此设备上。')
  const {theme, setTheme, palette, setPalette, graph, labels, grid, minimap, setCanvasOption} = useView()

  return (
    <div id="settings-content" className="settings-pane" role="tabpanel" aria-label={tr('外观')}>
      <Card>
        <CardHeader title={tr('明暗模式与语言')} description={hint} />
        <CardContent>
          <div style={{display: 'flex', flexDirection: 'column', gap: 12}}>
            <SegmentedControl<Theme>
              size="sm"
              variant="tray"
              value={theme}
              onChange={setTheme}
              aria-label={tr('明暗模式')}
              options={[
                {value: 'system', label: tr('跟随系统')},
                {value: 'light', label: tr('浅色')},
                {value: 'dark', label: tr('深色')},
              ]}
            />
            <LanguageSelect />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader title={tr('画布显示')} description={tr('控制无限画布的关系图谱、标签与缩略图覆盖层。')} />
        <CardContent>
          <div style={{display: 'flex', flexDirection: 'column', gap: 10}}>
            <Switch placement="end" checked={graph} onChange={e => setCanvasOption('graph', e.target.checked)} label={tr('显示脑图')} />
            <Switch placement="end" checked={labels} onChange={e => setCanvasOption('labels', e.target.checked)} label={tr('显示标题')} />
            <Switch placement="end" checked={grid} onChange={e => setCanvasOption('grid', e.target.checked)} label={tr('背景点阵')} />
            <Switch placement="end" checked={minimap} onChange={e => setCanvasOption('minimap', e.target.checked)} label={tr('导航缩略图')} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader title={tr('配色方案')} description={tr('所有配色均经过浅色与深色对比度校验，并同步应用到 affectUI 组件。')} />
        <CardContent>
          <section className="palette-list" role="radiogroup" aria-label={tr('配色方案')}>
            {Object.entries(palettes).map(([id, label]) => (
              <label key={id} title={hint}>
                <input type="radio" name="palette" checked={id === palette} onChange={() => setPalette(id as Palette)} />
                <span>{label}</span>
                <span className="palette-sample" data-palette={id} aria-hidden="true">
                  <i /><i /><i /><i /><i />
                </span>
              </label>
            ))}
          </section>
        </CardContent>
      </Card>
    </div>
  )
}
