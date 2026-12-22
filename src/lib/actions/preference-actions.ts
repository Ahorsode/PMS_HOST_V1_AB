"use server";

import prisma from "@/lib/db";
import { revalidateFarmPerformanceCaches } from "@/lib/performance/cache-tags";
import { getFarmRecord } from "@/lib/farm/farm-record";
import { getAppSettings } from "@/lib/settings/app-settings";
import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth/auth-utils";
import { belongsToFarm } from "@/lib/farm/farm-ownership";
import { checkWorkerPermissions } from "./staff-actions";

/** Settings are for the farm's owner and managers, like the page they are on. */
async function requireSettingsAccess() {
  const context = await getAuthContext();
  if (!context.activeFarmId) throw new Error("No active farm found");
  if (!context.isFarmOwner && context.role !== "OWNER" && context.role !== "MANAGER") {
    throw new Error("Unauthorized: Only the owner and managers can change settings");
  }
  return { activeFarmId: context.activeFarmId };
}

export async function updateFarmSettings(data: {
  eggRecordReminderTime?: string;
  feedRecordReminderTime?: string;
  growthTargetStandard?: number;
  defaultEggUnit?: string;
  allowEggUnitChange?: boolean;
  defaultEggSortMode?: string;
  allowEggSortModeChange?: boolean;
}) {
  const { activeFarmId } = await requireSettingsAccess();

  // The currency follows the farm's country (setFarmCountry), never this form.
  delete (data as { currency?: unknown }).currency;

  const settings = await prisma.farmSettings.upsert({
    where: { farmId: activeFarmId },
    update: data,
    create: {
      farmId: activeFarmId,
      ...data,
    },
  });

  revalidatePath("/dashboard/settings");
  revalidateFarmPerformanceCaches(activeFarmId);
  return settings;
}

export async function updateReorderLevel(inventoryId: string, reorderLevel: number) {
  const { activeFarmId } = await requireSettingsAccess();

  const updated = await prisma.inventory.update({
    where: { id: inventoryId, farmId: activeFarmId },
    data: { reorderLevel },
  });

  revalidatePath("/dashboard/inventory");
  revalidateFarmPerformanceCaches(activeFarmId);
  return updated;
}

export async function createVaccinationSchedule(data: {
  livestockId: string;
  vaccineName: string;
  scheduledDate: Date;
  notes?: string;
}) {
  const { activeFarmId } = await getAuthContext();
  if (!activeFarmId) throw new Error("No active farm found");

  const canEdit = await checkWorkerPermissions("health", "edit");
  if (!canEdit) throw new Error("Unauthorized: missing health edit permission");
  if (!(await belongsToFarm(prisma, "livestock", activeFarmId, data.livestockId))) {
    throw new Error("The selected batch was not found on this farm");
  }

  const schedule = await prisma.vaccinationSchedule.create({
    data: {
      batchId: data.livestockId,
      vaccineName: data.vaccineName,
      scheduledDate: data.scheduledDate,
      notes: data.notes,
      farmId: activeFarmId,
    },
  });

  revalidatePath(`/dashboard/livestock/${data.livestockId}`);
  revalidatePath(`/dashboard/flocks/${data.livestockId}`);
  revalidatePath(`/dashboard/health`);
  revalidateFarmPerformanceCaches(activeFarmId);
  return schedule;
}

export async function createMedicationSchedule(data: {
  livestockId: string;
  medicationName: string;
  scheduledDate: Date;
  notes?: string;
}) {
  const { activeFarmId } = await getAuthContext();
  if (!activeFarmId) throw new Error("No active farm found");

  const canEdit = await checkWorkerPermissions("health", "edit");
  if (!canEdit) throw new Error("Unauthorized: missing health edit permission");
  if (!(await belongsToFarm(prisma, "livestock", activeFarmId, data.livestockId))) {
    throw new Error("The selected batch was not found on this farm");
  }

  const schedule = await prisma.medicationSchedule.create({
    data: {
      batchId: data.livestockId,
      medicationName: data.medicationName,
      scheduledDate: data.scheduledDate,
      notes: data.notes,
      farmId: activeFarmId,
    },
  });

  revalidatePath(`/dashboard/livestock/${data.livestockId}`);
  revalidatePath(`/dashboard/flocks/${data.livestockId}`);
  revalidatePath(`/dashboard/health`);
  revalidateFarmPerformanceCaches(activeFarmId);
  return schedule;
}

export async function getFarmSettings() {
  const { activeFarmId } = await getAuthContext();
  if (!activeFarmId) return null;

  // The settings row comes with the farm record, which a page render has
  // usually loaded already (plan access and currency use it too).
  return (await getFarmRecord(activeFarmId))?.settings ?? null;
}

export async function getSalesSettings() {
  const { activeFarmId } = await getAuthContext();
  if (!activeFarmId) return null;

  // Every farm has a row after its first visit, so read it first and only
  // create one (with the admin defaults) when it is missing.
  const existing = await prisma.salesSettings.findUnique({ where: { farmId: activeFarmId } });
  if (existing) return existing;

  const { salesSettings } = await getAppSettings('farm-defaults');
  return prisma.salesSettings.upsert({
    where: { farmId: activeFarmId },
    update: {},
    create: { farmId: activeFarmId, ...salesSettings },
  });
}

export async function updateSalesSettings(data: {
  allowBatchOverride?: boolean;
  allowWorkerDiscounts?: boolean;
  defaultDiscountType?: string;
}) {
  const { activeFarmId } = await requireSettingsAccess();

  const settings = await prisma.salesSettings.upsert({
    where: { farmId: activeFarmId },
    update: data,
    create: {
      farmId: activeFarmId,
      ...data,
    },
  });

  revalidatePath("/dashboard/settings");
  revalidatePath("/dashboard/sales");
  return settings;
}
export async function getGrowthStandards(type?: any) {
  return await prisma.growthStandards.findMany({
    where: type ? { livestockType: type } : {}
  });
}

export async function getMonthlyProductionSummary() {
  const { activeFarmId } = await getAuthContext();
  if (!activeFarmId) return null;

  const thirtyDaysAgo = new Date(new Date().getTime() - 30 * 24 * 60 * 60 * 1000);

  const [eggs, expenses, orders, sales] = await Promise.all([
    prisma.eggProduction.aggregate({
      where: { farmId: activeFarmId, logDate: { gte: thirtyDaysAgo } },
      _sum: { eggsCollected: true }
    }),
    prisma.expense.aggregate({
      where: { farmId: activeFarmId, expenseDate: { gte: thirtyDaysAgo } },
      _sum: { amount: true }
    }),
    prisma.order.aggregate({
      where: { farmId: activeFarmId, orderDate: { gte: thirtyDaysAgo } },
      _sum: { totalAmount: true }
    }),
    prisma.sale.aggregate({
      where: { farmId: activeFarmId, saleDate: { gte: thirtyDaysAgo } },
      _sum: { totalAmount: true }
    })
  ]);

  const totalRevenue = (Number(orders._sum.totalAmount) || 0) + (Number(sales._sum.totalAmount) || 0);

  return {
    eggs: eggs._sum.eggsCollected || 0,
    expenses: Number(expenses._sum.amount) || 0,
    revenue: totalRevenue
  };
}
