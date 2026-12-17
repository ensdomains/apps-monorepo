import { resolve } from 'node:path'

/**
 * The folder the check starts from. `pnpm -w lint:agent` runs the root's
 * script from the repo's root whatever folder it is typed in, and passes that
 * folder as INIT_CWD; `--repo`, and the default of the current folder, are
 * read against it, so the command means the same from any folder.
 */
export const startFolder = (input: {
  readonly repo: string | undefined
  readonly cwd: string
  readonly typedIn: string | undefined
}): string => resolve(input.typedIn ?? input.cwd, input.repo ?? '.')
