import "@testing-library/jest-dom";

// React 18 act() requires this flag outside of @testing-library/react.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
