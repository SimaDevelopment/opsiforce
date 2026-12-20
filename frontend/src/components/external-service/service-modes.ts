import type { ServiceMode } from '@opsiforce/external-service-sdk/forms';

export const SERVICE_MODE_ORDER: readonly ServiceMode[] = ['shared', 'personal'];

export const SERVICE_MODES: Record<ServiceMode, { label: string; explanation: string }> = {
  shared: {
    label: 'Shared',
    explanation: 'Your Organization connects one account. Everyone allowed uses it.',
  },
  personal: {
    label: 'Personal',
    explanation: 'Each person connects their own account. Projects that use it open only for that person.',
  },
};
