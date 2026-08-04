<template lang="pug">
  .parent
    Child(text="hi")
</template>

<script>
import Child from '@/components/Child.vue';
import { formatName } from '@/helpers';

export default {
  name: 'PugParent',
  components: { Child },
  methods: {
    title() {
      return formatName('a', 'b');
    }
  }
};
</script>
