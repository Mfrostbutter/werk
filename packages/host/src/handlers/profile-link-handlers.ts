import {existsSync, statSync} from 'node:fs';

import type {AppContext} from '../app-context';
import type {Handlers} from '../dispatcher';
import {requireDesktop} from '../env';

type ProfileLinkHandlers = Pick<Handlers, 'openProfileLink'>;

/** Opens one of the active profile's links: a web address in the browser, a folder in the file manager. */
export function profileLinkHandlers(ctx: AppContext): ProfileLinkHandlers {
  return {
    async openProfileLink(id) {
      const link = ctx.settings.activeProfile?.links?.find(l => l.id === id);
      if (!link) throw new Error('This profile has no such link.');
      const desktop = requireDesktop(ctx.env);

      if (/^https?:\/\//i.test(link.target)) {
        await desktop.openExternal(link.target);

        return;
      }

      if (
        !existsSync(link.target) ||
        !statSync(link.target, {throwIfNoEntry: false})?.isDirectory()
      )
        throw new Error(`${link.label} can't be reached right now.`);
      const error = await desktop.openPath(link.target);
      if (error) throw new Error(error);
    },
  };
}
