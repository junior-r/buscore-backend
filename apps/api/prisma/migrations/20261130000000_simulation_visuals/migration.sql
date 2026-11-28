-- AlterEnum
ALTER TYPE "SchematicKind" ADD VALUE 'SIMULATION';

-- AlterTable
ALTER TABLE "schematics" ADD COLUMN     "status_code" VARCHAR(40);

-- AlterTable
ALTER TABLE "visual_suggestions" ADD COLUMN     "status_code" VARCHAR(40);
