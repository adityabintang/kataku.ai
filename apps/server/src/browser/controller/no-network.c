#define _GNU_SOURCE
#include <errno.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <unistd.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>

// The renderer receives bytes through CDP Fetch.fulfillRequest only. Kernel
// enforcement applies to the front process, all workers and descendants. It
// cannot create TCP/UDP/raw sockets even if interception times out or fails.
// The trusted Node controller owns the separately validated HTTP(S) transport.
#if defined(__x86_64__)
#define EXPECTED_ARCH AUDIT_ARCH_X86_64
#elif defined(__aarch64__)
#define EXPECTED_ARCH AUDIT_ARCH_AARCH64
#else
#error Unsupported architecture
#endif
#define DENY_CALL(nr) BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K,(nr),0,1), BPF_STMT(BPF_RET|BPF_K,SECCOMP_RET_ERRNO|EPERM)
static int isolate(void) {
  struct sock_filter filter[] = {
    BPF_STMT(BPF_LD|BPF_W|BPF_ABS,offsetof(struct seccomp_data,arch)),
    BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K,EXPECTED_ARCH,1,0),
    BPF_STMT(BPF_RET|BPF_K,SECCOMP_RET_KILL_PROCESS),
    BPF_STMT(BPF_LD|BPF_W|BPF_ABS,offsetof(struct seccomp_data,nr)),
#if defined(__x86_64__)
    BPF_JUMP(BPF_JMP|BPF_JGE|BPF_K,0x40000000,0,1),
    BPF_STMT(BPF_RET|BPF_K,SECCOMP_RET_ERRNO|ENOSYS),
#endif
    DENY_CALL(__NR_io_uring_setup),
    DENY_CALL(__NR_io_uring_enter),
    DENY_CALL(__NR_io_uring_register),
    DENY_CALL(__NR_ptrace),
    DENY_CALL(__NR_process_vm_readv),
    DENY_CALL(__NR_process_vm_writev),
    DENY_CALL(__NR_pidfd_getfd),
    BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K,__NR_socket,2,0),
    BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K,__NR_socketpair,1,0),
    BPF_STMT(BPF_RET|BPF_K,SECCOMP_RET_ALLOW),
    BPF_STMT(BPF_LD|BPF_W|BPF_ABS,offsetof(struct seccomp_data,args[0])),
    BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K,AF_UNIX,1,0),
    BPF_STMT(BPF_RET|BPF_K,SECCOMP_RET_ERRNO|EPERM),
    BPF_STMT(BPF_RET|BPF_K,SECCOMP_RET_ALLOW),
  };
  struct sock_fprog program = { .len=sizeof(filter)/sizeof(filter[0]),.filter=filter };
  if(prctl(PR_SET_NO_NEW_PRIVS,1,0,0,0)!=0)return -1;
  return prctl(PR_SET_SECCOMP,SECCOMP_MODE_FILTER,&program);
}
int main(int argc,char **argv) {
  if(geteuid()==0 || argc<2 || isolate()!=0){fputs("Renderer network isolation unavailable.\n",stderr);return 78;}
  if(strcmp(argv[1],"--probe")==0) {
    int families[]={AF_INET,AF_INET6,AF_PACKET};
    for(size_t i=0;i<sizeof(families)/sizeof(families[0]);i++) {
      int fd=socket(families[i],SOCK_STREAM,0);
      if(fd>=0){close(fd);return 78;}
      if(errno!=EPERM)return 78;
    }
    int local=socket(AF_UNIX,SOCK_STREAM,0);
    if(local<0)return 78;
    close(local);puts("{\"rendererNetworkDenied\":true}");return 0;
  }
  execvp(argv[1],argv+1);fputs("Renderer executable unavailable.\n",stderr);return 78;
}
