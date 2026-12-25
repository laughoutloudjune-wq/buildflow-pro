import { getPriceLookupData } from '@/actions/procurement/price-lookup'
import PriceLookupPageClient from './PriceLookupPageClient'

export default async function PriceLookupPage() {
  const data = await getPriceLookupData()
  return <PriceLookupPageClient data={data} />
}
