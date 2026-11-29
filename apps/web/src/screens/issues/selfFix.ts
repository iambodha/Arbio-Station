import type { CaseCategory } from '@arbio-station/voice-contracts';
import type { GuestStayView } from '../../domain/types';
import { t } from '../../i18n/i18n';
import '../../clients/mock/copy';

type Step = { id: string; text: string };

/** 2–3 things the guest can try first, built only from this unit's real data. Missing data = the step is left out. */
export function selfFixSteps(category: CaseCategory, stay: GuestStayView): Step[] {
  const { wifi, technical, amenities } = stay;
  const step = (id: string, vars?: Record<string, string>): Step => ({ id, text: t(`report.fix.${id}`, vars) });
  const fuse = technical.electrical ? step('fuse', { where: technical.electrical }) : null;
  const heater = amenities.find(a => /heater/i.test(a.name) && a.status === 'operational' && a.location);

  const steps: (Step | null)[] = (() => {
    switch (category) {
      case 'internet-tv':
        return [
          wifi && step('network', { ssid: wifi.ssid }),
          wifi && (wifi.routerLocation ? step('router', { where: wifi.routerLocation }) : step('routerAnywhere')),
          step('tvSource'),
        ];
      case 'electricity': return [fuse, step('unplug')];
      case 'heating-hot-water':
        return [
          step('thermostat'),
          technical.boiler || technical.heating ? step('boiler-reset', { boiler: technical.boiler ?? technical.heating ?? '' }) : null,
          heater ? step('heater', { where: heater.location! }) : null,
        ];
      case 'appliance': return [step('plug'), fuse];
      case 'water-leak': return [step('towels'), technical.water ? step('valve', { where: technical.water }) : null];
      case 'access': return [step('code'), step('battery')];
      default: return [];
    }
  })();
  return steps.filter((s): s is Step => !!s);
}
