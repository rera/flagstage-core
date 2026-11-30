import { serveBrandImage } from "../../../src/brand-image";

export const dynamic = "force-dynamic";

export async function GET() {
  return serveBrandImage("favicon");
}
