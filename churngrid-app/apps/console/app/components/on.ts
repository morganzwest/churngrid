/** The Components page is for building ChurnGrid, so it is only in development builds and in tests. */
export const componentsOn = () => process.env.NODE_ENV === 'development' || process.env.CHURNGRID_COMPONENTS === 'on';
