import { Button } from './Button'
import { cn, VERSION } from '@/lib/utils'

export class Base {}

export class Panel extends Base {}

export const Card = () => (
  <div className={cn('card', VERSION)}>
    <Button label="ok" />
  </div>
)
