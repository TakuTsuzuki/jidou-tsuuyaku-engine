#include <libproc.h>
#include <sys/resource.h>
#include <stdio.h>
#include <stdlib.h>
#include <mach/mach_time.h>
int main(int argc,char **argv) {
  mach_timebase_info_data_t base; mach_timebase_info(&base);
  double scale=(double)base.numer/base.denom/1e9;
  for(int i=1;i<argc;i++) {
    int pid=atoi(argv[i]); struct rusage_info_v4 r={0};
    if(proc_pid_rusage(pid,RUSAGE_INFO_V4,(rusage_info_t *)&r)==0)
      printf("%d %.9f %.9f %llu %llu\n",pid,(r.ri_user_time+r.ri_system_time)*scale,
        (r.ri_child_user_time+r.ri_child_system_time)*scale,r.ri_resident_size,r.ri_proc_start_abstime);
  }
  return 0;
}
