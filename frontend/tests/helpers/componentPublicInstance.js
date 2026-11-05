import { proxyRefs } from 'vue'

// Vue exposes this object to parent refs. VTU's wrapper.vm does not merge it
// for components whose setup returns a render function (including Element Plus).
export function getExposedInstance(wrapper) {
  const exposed = wrapper.vm.$.exposed
  if (!exposed) throw new Error('The component does not declare a public exposed instance')
  return proxyRefs(exposed)
}
