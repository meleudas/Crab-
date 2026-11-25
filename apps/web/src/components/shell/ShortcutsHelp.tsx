import { useEffect, useState } from 'react';
import { useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/uk';
import { EVENTS, on } from '../../lib/commands';
import { NAV_ITEMS } from '../../lib/nav';
import { Keys, Modal } from '../ui/primitives';

const GENERAL: { keys: string[]; label: MessageKey }[] = [
  { keys: ['Mod', 'K'], label: 'shortcuts.palette' },
  { keys: ['N'], label: 'shortcuts.newTx' },
  { keys: ['F'], label: 'shortcuts.filters' },
  { keys: ['/'], label: 'shortcuts.search' },
  { keys: ['?'], label: 'shortcuts.help' },
  { keys: ['Esc'], label: 'shortcuts.close' },
  { keys: ['↑', '↓'], label: 'shortcuts.listNav' },
  { keys: ['←', '→'], label: 'shortcuts.treeNav' },
];

/** Довідка гарячих клавіш («?»). */
export function ShortcutsHelp() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  useEffect(
    () =>
      on(EVENTS.openShortcuts, () => {
        setOpen(true);
      }),
    [],
  );
  return (
    <Modal
      open={open}
      onOpenChange={setOpen}
      title={t('shortcuts.title')}
      description={t('shortcuts.hint')}
      size="lg"
    >
      <div className="shortcuts">
        <section>
          <h3>{t('shortcuts.general')}</h3>
          <dl>
            {GENERAL.map((s) => (
              <div key={s.label} className="shortcut-row">
                <dt>{t(s.label)}</dt>
                <dd>
                  <Keys keys={s.keys} />
                </dd>
              </div>
            ))}
          </dl>
        </section>
        <section>
          <h3>{t('shortcuts.goTo')}</h3>
          <dl>
            {NAV_ITEMS.map((item) => (
              <div key={item.to} className="shortcut-row">
                <dt>{t(item.label)}</dt>
                <dd>
                  <Keys keys={['G', item.key]} />
                </dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </Modal>
  );
}
