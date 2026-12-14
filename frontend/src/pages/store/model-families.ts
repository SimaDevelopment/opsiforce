import type { CatalogModel, CatalogProvider } from '~/api/agents';

export const STANDARD_SPEED = 'Standard';

export interface ModelSpeed {
  name: string;
  model: CatalogModel;
}

export interface ModelFamily {
  id: string;
  name: string;
  speeds: ModelSpeed[];
}

export interface ProviderFamilies {
  id: string;
  name: string;
  families: ModelFamily[];
}

function familyNameOf(model: CatalogModel): string {
  return model.mode ? model.name.slice(0, -(model.mode.name.length + 1)) : model.name;
}

export function familiesOf(providers: CatalogProvider[]): ProviderFamilies[] {
  return providers.map((provider) => {
    const families = new Map<string, ModelFamily>();
    for (const model of provider.models) {
      const id = model.mode?.of ?? model.id;
      const family = families.get(id) ?? { id, name: familyNameOf(model), speeds: [] };
      family.speeds.push({ name: model.mode?.name ?? STANDARD_SPEED, model });
      families.set(id, family);
    }
    return { id: provider.id, name: provider.name, families: [...families.values()] };
  });
}
