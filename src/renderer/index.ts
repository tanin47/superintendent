const information = document.getElementById('info');
if (information) {
  information.innerText = `This app is using Chrome (v${window.versions.chrome()}), Node.js (v${window.versions.node()}), and Electron (v${window.versions.electron()})`;
}

const preloadPath = window.electron.getPreloadPath();
console.log(preloadPath);

const func = async (): Promise<void> => {
  const response = await window.versions.ping();
  console.log(response); // prints out 'pong'
};

func();
