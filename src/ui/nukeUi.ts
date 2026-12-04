import { NUKE, type Hazards } from '../sim/hazards';

/**
 * The interface of the nuclear bomb: a warning banner with the countdown, the white-out that fills the screen at the moment of the
 * blast, and the toolbar button's cooldown (it shows the seconds until the next bomb can be called).
 */
export class NukeUi {
  private readonly flash: HTMLElement;
  private readonly banner: HTMLElement;
  private shown = '';

  constructor() {
    this.flash = Object.assign(document.createElement('div'), { id: 'nuke-flash' });
    this.banner = Object.assign(document.createElement('div'), { id: 'nuke-warn', hidden: true });
    document.body.append(this.flash, this.banner);
  }

  /** `flash` is the white-out 0..1 for the camera right now; call every frame (with null hazards when there is no game). */
  update(hazards: Hazards | null, flash: number): void {
    this.flash.style.opacity = flash > 0.004 ? String(Math.min(1, flash)) : '0';
    const count = hazards?.nukes.find((n) => !n.detonated);
    this.banner.hidden = !count;
    if (count) {
      const text = `☢ NUCLEAR STRIKE IN ${Math.max(1, Math.ceil(count.warning))}`;
      if (text !== this.shown) {
        this.shown = text;
        this.banner.textContent = text;
      }
    }
    const button = document.querySelector<HTMLElement>('#toolbar button[data-tool="nuke"]');
    if (button) {
      const left = hazards ? Math.ceil(hazards.nukeCooldown) : 0;
      const label = left > 0 ? `Nuke ${left}s` : 'Nuke';
      if (button.textContent !== label) button.textContent = label;
      button.classList.toggle('cooling', left > 0);
    }
  }
}

export { NUKE };
