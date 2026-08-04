<template>
  <span class="child">{{ text }}</span>
</template>

<script>
export default {
  name: 'Child',
  props: { text: String }
};
</script>
