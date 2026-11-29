import { ShoppingBag } from 'lucide-react';
import { retailerIcon } from '../../utils/retailer-icons';
import './retailer-mark.css';

export function RetailerMark({ retailer }: { retailer: string }) {
  const icon = retailerIcon(retailer);
  return <span className="ord-retailer-mark" aria-hidden="true">
    {icon ? <img src={icon} alt="" /> : <ShoppingBag size={14}/>}
  </span>;
}
