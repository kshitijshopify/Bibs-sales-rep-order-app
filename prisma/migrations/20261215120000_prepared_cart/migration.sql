-- CreateTable
CREATE TABLE "PreparedCart" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "companyLocationId" TEXT NOT NULL,
    "lines" TEXT NOT NULL,
    "lineCount" INTEGER NOT NULL,
    "units" INTEGER NOT NULL,
    "note" TEXT,
    "staffUserId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "usedHow" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "usedAt" DATETIME
);

-- CreateIndex
CREATE INDEX "PreparedCart_shop_companyLocationId_status_idx" ON "PreparedCart"("shop", "companyLocationId", "status");

-- CreateIndex
CREATE INDEX "PreparedCart_shop_createdAt_idx" ON "PreparedCart"("shop", "createdAt");
