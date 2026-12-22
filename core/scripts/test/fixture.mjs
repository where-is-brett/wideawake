// The made-up project every test shares: a tea stand, with Marlo as its principal.
// CTX is the records context of FIXTURE.
import { readProject } from '../lib/project.mjs';
import { recordsContext } from '../lib/records.mjs';

export const FIXTURE_YAML = `wideawake: 0.1.0
core_hash: sha256:${'a'.repeat(64)}
project: tea-stand
principal:
  name: Marlo
records:
  top_page: platform.md
ahead_of_principal:
  default: off          # off | draft | plan | build
  streams:
    tea-stand: draft
  features:
    tea-stand/orders: build
decides:
  streams:
    tea-stand: Marlo    # Marlo | lead
  features:
    tea-stand/receipts: lead
`;

export const FIXTURE = readProject(FIXTURE_YAML).value;
export const CTX = recordsContext(FIXTURE);

// A file tree (path -> text) with the fixture's project file added.
export function withProject(files) {
  return { 'wideawake.yaml': FIXTURE_YAML, ...files };
}
