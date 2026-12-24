declare const className: string
declare const count: number
declare const isOpen: boolean
declare const isWide: boolean
declare const cn: (...parts: ReadonlyArray<string>) => string
declare const Card: (props: { readonly className: string }) => null

export const Lists = () => (
  <div>
    <div className={`flex ${className}`} /> {/* expect: cn-for-class-lists */}
    <div className={`${className} p-2`} /> {/* expect: cn-for-class-lists */}
    <div className={`grid ${isWide ? 'p-3' : 'p-5'}`} /> {/* expect: cn-for-class-lists */}
    <div className={`${className} ${className}`} /> {/* expect: cn-for-class-lists */}
    <Card className={`text-${className} font-bold`} /> {/* expect: cn-for-class-lists */}
    <div className={'flex ' + className} /> {/* expect: cn-for-class-lists */}
    <div className={['flex', className].join(' ')} /> {/* expect: cn-for-class-lists */}
    <div className={`grid-cols-${count}`} />
    <div className={`${className}${className}`} />
    <div className={`flex gap-2`} />
    <div className={`${isOpen ? 'flex gap-1' : 'hidden'}`} />
    <div className={` ${className} `} />
    <div className={isOpen ? 'flex gap-1' : 'hidden'} />
    <div className={cn('flex', `gap-${count}`, className)} />
    <div className="flex gap-2" />
    <div className={className} />
    <div data-state={`open ${className}`} />
    <div className={['flex', className].join('')} />
  </div>
)
