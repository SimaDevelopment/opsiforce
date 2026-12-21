import { Injectable } from '@nestjs/common';
import type { Field } from '@opsiforce/external-service-sdk';
import { SecretSealer } from '../../sealing/secret-sealer';
import type { ConfigurationLevel } from './configuration-levels';
import type { ConfigurationValues, SealingPlaceOf } from './configuration-values';
import { generatedOnCreation, repeatableItemIds, savedFormValues, type SavedFormValues } from './form-save';
import { GeneratedValueSource, type SaveOptions } from './generated-values';
import { withOwnUniqueValues } from './own-unique-values';
import type { Transaction } from './transaction';
import { savedKeepingValuesUnique } from './unique-values';

export interface LevelWrite {
  serviceId: string;
  level: ConfigurationLevel;
  form: readonly Field[];
  stored: ConfigurationValues | undefined;
  write: (saved: SavedFormValues) => Promise<string>;
}

export interface SubmittedLevelSave extends LevelWrite {
  submitted: unknown;
  placeOf: SealingPlaceOf;
  options?: SaveOptions;
  reservedKeys?: readonly string[];
  pickableUsers?: ReadonlySet<string>;
}

export interface StartedLevelSave extends Omit<LevelWrite, 'stored'> {
  placeOf: SealingPlaceOf;
}

export interface CopiedLevelSave extends LevelWrite {
  copied: ConfigurationValues;
}

export interface PutBackLevelSave extends LevelWrite {
  values: ConfigurationValues;
}

@Injectable()
export class LevelSaves {
  constructor(
    private readonly sealer: SecretSealer,
    private readonly generatedValues: GeneratedValueSource
  ) {}

  submitted(tx: Transaction, save: SubmittedLevelSave): Promise<SavedFormValues> {
    const options = save.options ?? {};
    const stored = save.stored ?? {};
    const itemIds = repeatableItemIds();
    return savedKeepingValuesUnique(tx, {
      serviceId: save.serviceId,
      form: save.form,
      holder: save.level,
      stored,
      prepare: (chosen) => {
        itemIds.restart();
        return savedFormValues({
          sealer: this.sealer,
          form: save.form,
          stored,
          submitted: save.submitted,
          placeOf: save.placeOf,
          reservedKeys: save.reservedKeys,
          keepRenamedKeys: options.keepRenamedKeys,
          pickableUsers: save.pickableUsers,
          generation: { source: this.generatedValues, fillEmpty: true, rotate: options.rotate, chosen },
          newItemId: itemIds.next,
        });
      },
      write: save.write,
    });
  }

  started(tx: Transaction, save: StartedLevelSave): Promise<SavedFormValues> {
    return savedKeepingValuesUnique(tx, {
      serviceId: save.serviceId,
      form: save.form,
      holder: save.level,
      stored: {},
      prepare: (chosen) =>
        generatedOnCreation({
          sealer: this.sealer,
          form: save.form,
          placeOf: save.placeOf,
          generation: { source: this.generatedValues, fillEmpty: true, chosen },
        }),
      write: save.write,
    });
  }

  copied(tx: Transaction, save: CopiedLevelSave): Promise<SavedFormValues> {
    const stored = save.stored ?? {};
    return savedKeepingValuesUnique(tx, {
      serviceId: save.serviceId,
      form: save.form,
      holder: save.level,
      stored,
      prepare: (chosen) =>
        withOwnUniqueValues(save.form, save.copied, stored, {
          generate: (field, path) => chosen.get(path) ?? this.generatedValues.next(field.generate),
        }),
      write: save.write,
    });
  }

  putBack(tx: Transaction, save: PutBackLevelSave): Promise<SavedFormValues> {
    return savedKeepingValuesUnique(tx, {
      serviceId: save.serviceId,
      form: save.form,
      holder: save.level,
      stored: save.stored ?? {},
      prepare: () => ({ values: save.values, generated: [] }),
      write: save.write,
    });
  }
}
