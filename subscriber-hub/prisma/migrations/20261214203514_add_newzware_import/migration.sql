/*
  Warnings:

  - A unique constraint covering the columns `[newzwareSubNum]` on the table `Subscription` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterEnum
ALTER TYPE "DeliveryMethod" ADD VALUE 'DIGITAL';

-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN     "importNotes" TEXT,
ADD COLUMN     "loginId" TEXT,
ADD COLUMN     "multiStep" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "newzwareSubNum" INTEGER,
ADD COLUMN     "rateId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_newzwareSubNum_key" ON "Subscription"("newzwareSubNum");

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_rateId_fkey" FOREIGN KEY ("rateId") REFERENCES "Rate"("id") ON DELETE SET NULL ON UPDATE CASCADE;
